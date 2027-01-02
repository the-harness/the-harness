import type { Component } from "vue";
import { onScopeDispose, shallowReactive } from "reactivity";

export const customMarkdownTags = shallowReactive<Record<string, Component<any>>>({});

export function useMarkdownTag(tag: string, component: Component<any>): void {
  customMarkdownTags[tag] = component;
  onScopeDispose(() => {
    if (customMarkdownTags[tag] === component) delete customMarkdownTags[tag];
  });
}
