import type { RepoPoolEntry } from "../../../desktop/src/repo-pool-shared";

/**
 * [fork] 预览模式的仓库池演示数据。真实数据来自 Main 的 repos.yaml，预览只读这一份，
 * 设置页在预览下的增删改只动本地状态。地址与名称均为虚构。
 */
export const PREVIEW_REPO_POOL: readonly RepoPoolEntry[] = [
  { id: "5b1f0c2e-7a3d-4e8f-9c1a-2d4b6e8f0a11", name: "billing-settle-apack", urlSsh: "ssh://git@git.example.invalid:2222/platform/billing-settle-apack.git", urlHttp: "http://git.example.invalid/platform/billing-settle-apack.git", description: "settlement apack repository" },
  { id: "5b1f0c2e-7a3d-4e8f-9c1a-2d4b6e8f0a12", name: "billing-composite", urlSsh: "ssh://git@git.example.invalid:2222/platform/billing-composite.git", urlHttp: "http://git.example.invalid/platform/billing-composite.git", description: "" },
  { id: "5b1f0c2e-7a3d-4e8f-9c1a-2d4b6e8f0a13", name: "order-center", urlSsh: "ssh://git@git.example.invalid:2222/platform/order-center.git", urlHttp: "http://git.example.invalid/platform/order-center.git", description: "order domain service" },
  { id: "5b1f0c2e-7a3d-4e8f-9c1a-2d4b6e8f0a14", name: "settle-engine", urlSsh: "ssh://git@git.example.invalid:2222/platform/settle-engine.git", urlHttp: "http://git.example.invalid/platform/settle-engine.git", description: "" },
  { id: "5b1f0c2e-7a3d-4e8f-9c1a-2d4b6e8f0a15", name: "invoice-service", urlSsh: "ssh://git@git.example.invalid:2222/platform/invoice-service.git", urlHttp: "http://git.example.invalid/platform/invoice-service.git", description: "invoice issuing and retry" },
  { id: "5b1f0c2e-7a3d-4e8f-9c1a-2d4b6e8f0a16", name: "driver-ledger", urlSsh: "ssh://git@git.example.invalid:2222/platform/driver-ledger.git", urlHttp: "http://git.example.invalid/platform/driver-ledger.git", description: "" },
  { id: "5b1f0c2e-7a3d-4e8f-9c1a-2d4b6e8f0a17", name: "batch-exporter", urlHttp: "http://git.example.invalid/platform/batch-exporter.git", description: "HTTP only" },
  { id: "5b1f0c2e-7a3d-4e8f-9c1a-2d4b6e8f0a18", name: "common-tools", urlSsh: "ssh://git@git.example.invalid:2222/platform/common-tools.git", description: "SSH only" },
];

/** 每次返回一份副本，预览下的增删改不会污染这份常量。 */
export function getPreviewRepoPool(): RepoPoolEntry[] {
  return PREVIEW_REPO_POOL.map((entry) => ({ ...entry }));
}
