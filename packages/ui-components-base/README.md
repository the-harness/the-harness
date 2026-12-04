```ts
export { ActionMenu, ContextMenu, Menu, MenuGroup, MenuItem, MenuAction, MenuSubmenu, type ResolvedMenuGroup } from "@harness/ui-menu"; // 共享菜单组件和数据类型
const Button: Component<{ variant?: "primary" | "secondary" | "text"; type?: "button" | "submit" | "reset"; disabled?: boolean }>
const IconButton: Component<{ icon: string; label: string; active?: boolean; buttonRef?(button: HTMLButtonElement | null): void }>
const Notice: Component<{ severity?: "success" | "info" | "warning" | "error"; variant?: "inline" | "banner"; dismissible?: boolean; dismissLabel?: string }>
const Pane: Component<{ title: string; count?: number; open?: boolean }>
const SelectBox: Component<{ options: readonly SelectOption[]; ariaLabel?: string; modelValue: string }>
const Switch: Component<{ label?: string; ariaLabel?: string; disabled?: boolean; modelValue: boolean }>
const ImageLightbox: Component<{ images: readonly LightboxImageItem[]; index: number }> // 全屏图片灯箱预览
```
