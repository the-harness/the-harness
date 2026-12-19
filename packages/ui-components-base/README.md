```ts
export { ActionMenu, ContextMenu, Menu, MenuGroup, MenuItem, MenuAction, MenuSubmenu, type ResolvedMenuGroup } from "@harness/ui-menu"; // Shared menu components and data types
const Button: Component<{ variant?: "primary" | "secondary" | "text"; type?: "button" | "submit" | "reset"; disabled?: boolean }>
const IconButton: Component<{ icon: string; label: string; active?: boolean; buttonRef?(button: HTMLButtonElement | null): void }>
const Notice: Component<{ severity?: "success" | "info" | "warning" | "error"; variant?: "inline" | "banner"; dismissible?: boolean; dismissLabel?: string }>
const Pane: Component<{ title: string; count?: number; open?: boolean }>
const SearchInput: Component<{ modelValue: string; placeholder?: string; ariaLabel?: string; ariaInvalid?: boolean | "true" | "false"; ariaDescribedby?: string; invalid?: boolean }>
const SelectBox: Component<{ options: readonly SelectOption[]; ariaLabel?: string; modelValue: string }>
const Switch: Component<{ label?: string; ariaLabel?: string; disabled?: boolean; modelValue: boolean }>
interface LightboxImageItem { readonly url: string; readonly filename?: string; readonly unavailable?: boolean } // Image URL, filename, and load-failure state
const ImageLightbox: Component<{ images: readonly LightboxImageItem[]; index: number }> // Fullscreen image lightbox preview
preventCompositionSubmit(event: KeyboardEvent): void // Prevent IME confirmation from submitting a form
```
