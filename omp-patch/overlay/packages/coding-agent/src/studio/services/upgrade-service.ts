import { isHarnessInjectedUserMessage } from "../generated/contracts/transcript-projection";
import { runtimeText } from "../locale";
import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import * as path from "node:path";
import { directoryExists, normalizePathForComparison } from "@oh-my-pi/pi-utils";
import type { AgentSession } from "../../session/agent-session";
import { createForeignSessionStore, persistForeignSession } from "../../session/foreign-session-import";
import type { ForeignSessionInfo } from "../../session/foreign-session-store";
import type { UpgradeOperation, ForeignSessionSummary } from "../runtime-upgrade-protocol";
import type { StudioBtwService } from "./btw-service";
import { SessionControlError } from "./session-control-service";
import { extractImagePastePathsFromText } from "../../modes/view-model/prompt/custom-editor";
import { loadImageInput } from "../../utils/image-loading";
import type { ImageContent } from "@oh-my-pi/pi-ai";

function deliverySummaryPrompt(language: "zh" | "en", instructions?: string): string {
	const extra = instructions?.trim();
	const zh = [
		"你要为 Multica 工单写「交付内容」。请根据当前对话中实际完成的改动与验证结果，直接输出一段 Markdown 正文，不要开场白，不要重复「交付」标题或工单编号。",
		"",
		"要求：",
		"- 用加粗小标题或二级标题分段：改了什么 / 验证 / 未完成与风险（没有风险可省略）。",
		"- 写清楚改动的文件、行为变化、验证方式与结果。",
		"- 只写对话里真实出现的事实；未验证的内容明确写未验证，不要编造。",
		"- 使用简洁中文。",
		...(extra ? ["", `补充要求：${extra}`] : []),
	].join("\n");
	const en = [
		"Write the delivery content for a Multica issue. Based on what was actually changed and verified in this conversation, output Markdown directly with no preamble and without repeating the delivery heading or issue key.",
		"",
		"Requirements:",
		"- Use bold headings or level-two headings for: what changed / verification / remaining work and risks (omit the last when none).",
		"- State the changed files, behavior changes, and how each item was verified.",
		"- Only include facts that appear in the conversation; say explicitly when something was not verified and never invent results.",
		"- Use concise English.",
		...(extra ? ["", `Additional instructions: ${extra}`] : []),
	].join("\n");
	return language === "en" ? en : zh;
}

/** Native Runtime facilities shared with GUI; no CLI/TUI automation. */
export class StudioUpgradeService {
	#deliverySummarizing = false;
	constructor(
		readonly session: AgentSession,
		readonly btw: StudioBtwService,
		readonly foreignStore = createForeignSessionStore,
	) {}
	async execute(operation: UpgradeOperation): Promise<unknown> {
		switch (operation.kind) {
			case "btw.images.resolve": {
				const paths = extractImagePastePathsFromText(operation.text);
				const images: ImageContent[] = [];
				for (const file of paths ?? []) {
					const image = await loadImageInput({
						path: file,
						cwd: this.session.sessionManager.getCwd(),
						autoResize: false,
					});
					if (!image) throw new Error(`Cannot read pasted image: ${file}`);
					images.push({ type: "image", mimeType: image.mimeType, data: image.data });
				}
				return { images };
			}
			case "btw.history.list":
				return this.btw.historyList();
			case "btw.history.read":
				return this.btw.historyRead(operation.topicId);
			case "btw.history.steer":
				return this.btw.steer(operation.sessionId, operation.topicId, operation.revision);
			case "btw.followUp":
				return this.btw.followUp(operation.topicId, operation.question, operation.images);
			case "session.models.mentions": {
				const scoped = this.session.scopedModels.map(row => row.model);
				const models = scoped.length ? scoped : this.session.modelRegistry.getAvailable();
				return {
					sessionId: this.session.sessionId,
					mentions: this.session.modelMentions.map(mention => ({ ...mention })),
					available: models.map(model => ({
						selector: model.provider + "/" + model.id,
						name: model.name,
						image: model.input.includes("image"),
						efforts: getSupportedEfforts(model).flatMap(level => {
							const mention = this.session.resolveModelMention(`${model.provider}/${model.id}:${level}`);
							return mention?.thinkingLevel === level
								? [{ selector: mention.selector, name: mention.name }]
								: [];
						}),
					})),
					activeModelImage: this.session.model?.input.includes("image") === true,
				};
			}
			case "runtime.auth.get":
			case "runtime.auth.set":
			case "runtime.auth.remove": {
				const auth = this.session.modelRegistry.authStorage;
				if (operation.provider !== "typesafe" && operation.kind !== "runtime.auth.get")
					throw new SessionControlError(
						"COMMAND_BLOCKED",
						"Use search.credentials with an explicit credential target",
					);
				try {
					if (operation.kind === "runtime.auth.set")
						await auth.credentials.set(operation.provider, { type: "api_key", key: operation.apiKey });
					if (operation.kind === "runtime.auth.remove") await auth.credentials.remove(operation.provider);
					const last =
						operation.provider === "typesafe"
							? [...this.session.sessionManager.getBranch()]
									.reverse()
									.find(
										entry =>
											entry.type === "model_usage" &&
											entry.purpose === "auto-thinking" &&
											entry.stopReason !== "error" &&
											entry.stopReason !== "aborted",
									)
							: undefined;
					return {
						provider: operation.provider,
						configured: auth.keys.source(operation.provider) !== undefined,
						...(last?.type === "model_usage"
							? { lastJudgment: { purpose: last.purpose, provider: last.provider, model: last.model } }
							: {}),
					};
				} catch {
					throw new SessionControlError("COMMAND_BLOCKED", "Credential storage is unavailable");
				}
			}
			case "session.import.list": {
				const store = this.foreignStore(operation.source);
				const here = normalizePathForComparison(this.session.sessionManager.getCwd());
				const sessions = (await store.list())
					.filter(info => operation.scope === "all" || normalizePathForComparison(info.cwd) === here)
					.sort((a, b) => b.modified.getTime() - a.modified.getTime())
					.slice(0, 200);
				return { sessions: await Promise.all(sessions.map(session => this.#summary(session))) };
			}
			case "session.import.preview":
			case "session.import.execute": {
				const store = this.foreignStore(operation.source);
				const matches = (await store.list()).filter(session => session.id === operation.sourceId);
				if (matches.length !== 1)
					throw new SessionControlError(
						"INVALID_ARGUMENT",
						"Source session is missing or ambiguous; refresh the list",
					);
				const info = matches[0]!;
				if (operation.kind === "session.import.preview") {
					const converted = await store.load(info);
					const text = converted
						.getBranch()
						.flatMap(entry => {
							if (entry.type !== "message") return [];
							const message = entry.message;
							if (
								(message.role !== "user" && message.role !== "assistant") ||
								isHarnessInjectedUserMessage(message)
							)
								return [];
							const body =
								typeof message.content === "string"
									? message.content
									: message.content.flatMap(part => (part.type === "text" ? [part.text] : [])).join("\n");
							return [message.role + ": " + body];
						})
						.join("\n\n")
						.slice(0, 32768);
					const branch = converted.getBranch();
					const model = branch.findLast(entry => entry.type === "model_change")?.model;
					const thinking = branch.findLast(entry => entry.type === "thinking_level_change")?.thinkingLevel;
					return { session: { ...(await this.#summary(info)), model, thinkingLevel: thinking }, preview: text };
				}
				if (
					!operation.targetCwd &&
					!(await directoryExists(info.cwd)) &&
					(!operation.fallbackCwd || !(await directoryExists(operation.fallbackCwd)))
				)
					throw new SessionControlError(
						"INVALID_ARGUMENT",
						"The source working directory is missing; select an existing workspace",
					);
				if (
					operation.targetCwd &&
					(!path.isAbsolute(operation.targetCwd) || !(await directoryExists(operation.targetCwd)))
				)
					throw new SessionControlError(
						"INVALID_ARGUMENT",
						runtimeText("请选择已存在的绝对目录。", "Choose an existing absolute import directory."),
					);
				// Retry dedupe lives in the dispatcher's receipt cache (keyed by
				// requestId / idempotencyKey); each dispatch gets a fresh
				// commandId, so a per-command table here could never hit.
				const imported = await persistForeignSession(store, info, {
					targetCwd: operation.targetCwd,
					...(operation.fallbackCwd ? { fallbackCwd: operation.fallbackCwd } : {}),
					suppressBreadcrumb: true,
				});
				return {
					imported: true as const,
					sessionId: imported.getSessionId(),
					cwd: imported.getCwd(),
				};
			}
			case "delivery.summarize": {
				if (this.#deliverySummarizing) {
					throw new SessionControlError(
						"BUSY_STREAMING",
						runtimeText("正在生成交付摘要，请稍候。", "A delivery summary is already being generated."),
					);
				}
				if (!this.session.model) {
					throw new SessionControlError(
						"CAPABILITY_UNAVAILABLE",
						runtimeText("当前会话没有可用模型。", "No active model on this session."),
					);
				}
				this.#deliverySummarizing = true;
				try {
					const result = await this.session.runEphemeralTurn({
						promptText: deliverySummaryPrompt(operation.language ?? "zh", operation.instructions),
						dedupeReply: false,
						replyMaxBytes: 64 * 1024,
						purpose: "delivery-summary",
					});
					const text = result.replyText.trim();
					if (!text) {
						throw new SessionControlError(
							"COMMAND_BLOCKED",
							runtimeText("模型没有返回交付内容。", "The model returned no delivery content."),
						);
					}
					return { sessionId: this.session.sessionId, text };
				} catch (error) {
					if (error instanceof SessionControlError) throw error;
					throw new SessionControlError(
						"COMMAND_BLOCKED",
						error instanceof Error
							? error.message
							: runtimeText("生成交付摘要失败。", "Could not generate the delivery summary."),
					);
				} finally {
					this.#deliverySummarizing = false;
				}
			}
		}
	}
	async #summary(info: ForeignSessionInfo): Promise<ForeignSessionSummary> {
		return {
			source: info.source,
			sourceId: info.id,
			title: (info.title ?? info.firstMessage ?? info.id).slice(0, 512),
			directoryName: path.basename(info.cwd),
			matchesCurrentProject:
				normalizePathForComparison(info.cwd) === normalizePathForComparison(this.session.sessionManager.getCwd()),
			cwdExists: await directoryExists(info.cwd),
			modifiedAt: info.modified.toISOString(),
			...(info.messageCount === undefined ? {} : { messageCount: info.messageCount }),
			...(info.firstMessage === undefined ? {} : { firstMessage: info.firstMessage.slice(0, 2048) }),
		};
	}
}
