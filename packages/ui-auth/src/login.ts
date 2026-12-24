export function formatLoginHtml(document: string, styles: string): string {
  return document.replace("/* @harness/ui-auth/login.css */", () => styles);
}
