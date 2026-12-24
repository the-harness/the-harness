<script setup lang="ts">
import type { BrowserSessionController } from "@harness/browser-proxy/ui";
import { RpcClientService } from "@harness/rpc";
import { useService } from "@harness/ui-di";
import { ref, watch } from "vue";
import {
  BrowserAuthRpcContract,
  type CredentialSummary,
  type DetectedLoginForm,
} from "../contract.ts";
import AutofillBar from "./AutofillBar.vue";
import { detectLoginFormsForSession, fillLoginFormForSession } from "./autofill-client.ts";

const props = defineProps<{
  readonly session: BrowserSessionController;
}>();

const authRpc = useService(RpcClientService).use(BrowserAuthRpcContract);

const matches = ref<readonly CredentialSummary[]>([]);
const detectedForms = ref<readonly DetectedLoginForm[]>([]);
const dismissed = ref(false);
const filling = ref(false);
let scanSeq = 0;

function extractOrigin(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

async function scanAndMatch(rawUrl: string): Promise<void> {
  const seq = ++scanSeq;
  const origin = extractOrigin(rawUrl);
  if (!origin) {
    matches.value = [];
    detectedForms.value = [];
    return;
  }

  try {
    const forms = await detectLoginFormsForSession(props.session);
    if (seq !== scanSeq) return;
    detectedForms.value = forms;
    if (forms.length === 0) {
      matches.value = [];
      return;
    }

    const creds = await authRpc.listCredentials({ origin });
    if (seq !== scanSeq) return;
    matches.value = creds;
  } catch {
    if (seq === scanSeq) {
      matches.value = [];
      detectedForms.value = [];
    }
  }
}

async function handleFill(credentialId: string): Promise<void> {
  const origin = extractOrigin(props.session.url.value);
  if (!origin) return;
  filling.value = true;
  try {
    const secret = await authRpc.getCredential({ id: credentialId, expectedOrigin: origin });
    if (!secret) return;
    // Re-verify active origin after async RPC in case the tab navigated mid-fill
    if (extractOrigin(props.session.url.value) !== origin) return;
    await fillLoginFormForSession(props.session, {
      username: secret.username,
      password: secret.password,
      formIndex: detectedForms.value[0]?.formIndex ?? 0,
    });
  } finally {
    filling.value = false;
  }
}

watch(
  () => props.session.url.value,
  () => {
    dismissed.value = false;
  },
);

watch(
  () => [props.session.url.value, props.session.loading.value] as const,
  ([url, loading]) => {
    if (!url) {
      matches.value = [];
      detectedForms.value = [];
      return;
    }
    if (!loading) {
      void scanAndMatch(url);
    }
  },
  { immediate: true },
);
</script>

<template>
  <AutofillBar
    v-if="!dismissed && matches.length > 0"
    :credentials="matches"
    :loading="filling"
    @fill="handleFill"
    @dismiss="dismissed = true"
  />
  <slot />
</template>
