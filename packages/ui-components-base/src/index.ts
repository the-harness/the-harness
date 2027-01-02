import "./controls.css";
export { ActionMenu, ContextMenu, Menu, MenuGroup, MenuItem, MenuAction, MenuSubmenu, type ResolvedMenuGroup } from "@harness/ui-menu";
import Button from "./Button.vue";
import IconButton from "./IconButton.vue";
import Notice from "./Notice.vue";
import Pane from "./Pane.vue";
import SearchInput from "./SearchInput.vue";
import SelectBox from "./SelectBox.vue";
import Switch from "./Switch.vue";
import type { NoticeSeverity, SelectOption } from "./types.ts";

export { Button, IconButton, Notice, Pane, SearchInput, SelectBox, Switch, type NoticeSeverity, type SelectOption };

export { default as PresetIcon } from "./PresetIcon.vue";
export { default as HoverPopover } from "./HoverPopover.vue";
export { default as ImageLightbox, type LightboxImageItem } from "./ImageLightbox.vue";

export function preventCompositionSubmit(event: KeyboardEvent): void {
  if (event.key === "Enter" && (event.isComposing || event.keyCode === 229)) {
    event.preventDefault();
  }
}

export {
  useCopyAction,
  type UseCopyActionOptions,
  type UseCopyActionReturn,
} from "./useCopyAction.ts";
