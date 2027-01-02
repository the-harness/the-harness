import { ref } from "vue";

export type BrowserAccountsTab = "import" | "logins";

export const browserAccountsTab = ref<BrowserAccountsTab>("import");
export const browserImportContextHost = ref<string | null>(null);
