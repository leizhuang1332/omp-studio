import { useRef, useState } from "react";
import { MenuEntries, Popover, type MenuEntry } from "../../fileBrowser/FileBrowserChrome";

interface ActionMenuProps {
  readonly label: string;
  readonly entries: readonly MenuEntry[];
  readonly className?: string;
}

/**
 * [fork] 一个按钮，点开是一个菜单。菜单用的是上游文件浏览器的那套（Popover + MenuEntries），
 * 所以键盘上下移动、点外面关闭、Esc 关闭都是现成的。
 */
export function ActionMenu({ label, entries, className = "btn small ghost" }: ActionMenuProps) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button type="button" className={className} ref={button} aria-haspopup="menu" aria-expanded={anchor !== null} onClick={() => setAnchor(button.current)}>
        {label}
      </button>
      {anchor === null ? null : (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} label={label}>
          <MenuEntries entries={entries} onClose={() => setAnchor(null)} />
        </Popover>
      )}
    </>
  );
}
