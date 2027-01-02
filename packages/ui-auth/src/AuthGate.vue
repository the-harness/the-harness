<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: InputBox, Button. Adaptation: Workbench sign-in sharing standalone styles; brand artwork from ui-workbench-shell/src/brand-mark.svg. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { nextTick, onMounted, ref, useId } from "vue";

const props = withDefaults(
  defineProps<{
    baseUrl?: string;
  }>(),
  {
    baseUrl: "/api/auth",
  },
);

const authChecked = ref(false);
const authCheckFailed = ref(false);
const authenticated = ref(false);
const password = ref("");
const loginError = ref("");
const invalidPassword = ref(false);
const loggingIn = ref(false);
const passwordInput = ref<HTMLInputElement | null>(null);
const loginId = useId();

async function checkAuthentication() {
  if (loggingIn.value) return;
  authChecked.value = false;
  authCheckFailed.value = false;
  loginError.value = "";
  try {
    const res = await fetch(`${props.baseUrl}/status`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error("Authentication status is unavailable");
    const data = (await res.json()) as { authRequired?: boolean; authenticated?: boolean };
    authenticated.value = data.authRequired === false || data.authenticated === true;
  } catch {
    authCheckFailed.value = true;
    loginError.value = "Unable to check authentication. Retry the check or sign in.";
  } finally {
    authChecked.value = true;
    if (!authenticated.value) {
      await nextTick();
      passwordInput.value?.focus();
    }
  }
}

onMounted(checkAuthentication);

function clearLoginError() {
  loginError.value = "";
  invalidPassword.value = false;
}

async function submitLogin() {
  if (!password.value || loggingIn.value) return;
  loggingIn.value = true;
  clearLoginError();
  try {
    const res = await fetch(`${props.baseUrl}/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: password.value }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      loginError.value = data.error ?? "Login failed";
      invalidPassword.value = res.status === 401;
      return;
    }
    password.value = "";
    authenticated.value = true;
  } catch (error) {
    loginError.value = error instanceof Error && error.name === "TimeoutError"
      ? "Sign in timed out. Please try again."
      : "Network error. Please try again.";
  } finally {
    loggingIn.value = false;
    if (loginError.value) {
      await nextTick();
      passwordInput.value?.focus();
    }
  }
}
</script>

<template>
  <div v-if="!authChecked" class="harness-boot-shell">
    <div class="harness-boot-bar" />
    <div class="harness-boot-body">
      <div class="harness-boot-act" />
      <div class="harness-boot-left" />
      <div class="harness-boot-main">
        <p role="status">Checking authentication…</p>
      </div>
      <div class="harness-boot-right" />
    </div>
    <div class="harness-boot-status" />
  </div>
  <main v-else-if="!authenticated" class="harness-login">
    <div class="harness-login-layout">
      <div class="harness-login-brand">
        <svg
          class="harness-login-brand-mark"
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 208 151.20663076760636"
          fill="currentColor"
          role="img"
          aria-label="THE HARNESS"
        >
          <path d="M19.447 22.266L19.447 100.618L45.659 100.618L45.659 22.266L65.388 22.266L65.388 0.000L0.000 0.000L0.000 22.266ZM68.770 0.000L68.770 100.618L94.981 100.618L94.981 59.187L111.046 59.187L111.046 100.618L137.257 100.618L137.257 0.000L111.046 0.000L111.046 36.921L94.981 36.921L94.981 0.000ZM147.122 0.000L147.122 100.618L208.000 100.618L208.000 79.198L173.333 79.198L173.333 59.187L204.618 59.187L204.618 38.612L173.333 38.612L173.333 21.420L206.732 21.420L206.732 0.000Z" />
          <path d="M0.000 110.406L0.000 150.588L10.468 150.588L10.468 134.042L16.883 134.042L16.883 150.588L27.351 150.588L27.351 110.406L16.883 110.406L16.883 125.150L10.468 125.150L10.468 110.406ZM44.403 118.622L41.532 135.674L47.385 135.674L44.515 118.622ZM51.043 110.406L60.835 150.588L49.693 150.588L48.623 143.553L40.294 143.553L39.225 150.588L28.251 150.588L37.874 110.406ZM72.035 127.401L72.035 117.947L74.061 117.947Q76.424 117.947 77.465 119.016Q78.506 120.085 78.506 122.618Q78.506 124.756 77.437 126.079Q76.368 127.401 74.117 127.401ZM61.567 110.406L61.567 150.588L72.035 150.588L72.035 134.492L74.792 134.492Q75.749 134.492 76.396 134.746Q77.043 134.999 77.465 135.646Q77.887 136.293 78.056 137.419Q78.225 138.544 78.225 140.233L78.225 142.934Q78.225 143.553 78.253 144.538Q78.281 145.523 78.366 146.592Q78.450 147.661 78.647 148.730Q78.844 149.800 79.238 150.588L90.381 150.588L90.381 150.025Q89.874 149.743 89.649 149.434Q89.424 149.124 89.199 148.787Q89.030 148.449 88.918 147.830Q88.805 147.211 88.749 146.451Q88.693 145.691 88.693 144.847Q88.693 144.003 88.693 143.215L88.693 139.782Q88.693 135.730 87.286 133.423Q85.879 131.116 82.108 130.778L82.108 130.666Q85.710 130.103 87.342 127.627Q88.974 125.150 88.974 121.098Q88.974 118.791 88.383 116.821Q87.792 114.852 86.470 113.417Q85.147 111.982 83.037 111.194Q80.926 110.406 77.944 110.406ZM92.857 110.406L92.857 150.588L102.649 150.588L102.649 125.769L102.762 125.769L109.740 150.588L121.221 150.588L121.221 110.406L111.429 110.406L111.429 135.168L111.316 135.168L104.563 110.406ZM125.160 110.406L125.160 150.588L149.472 150.588L149.472 142.033L135.628 142.033L135.628 134.042L148.121 134.042L148.121 125.826L135.628 125.826L135.628 118.960L148.965 118.960L148.965 110.406ZM167.931 121.999L177.723 121.999Q177.723 115.527 174.656 112.572Q171.589 109.618 164.723 109.618Q158.082 109.618 154.818 112.826Q151.554 116.033 151.554 122.168Q151.554 125.713 152.764 127.908Q153.974 130.103 155.803 131.453Q157.632 132.804 159.771 133.648Q161.909 134.492 163.738 135.308Q165.567 136.124 166.777 137.278Q167.987 138.432 167.987 140.401Q167.987 142.033 167.115 143.159Q166.242 144.285 164.610 144.285Q163.091 144.285 162.134 143.243Q161.177 142.202 161.177 139.614L161.177 138.657L151.048 138.657L151.048 140.064Q151.048 143.215 151.948 145.354Q152.848 147.492 154.565 148.815Q156.281 150.137 158.786 150.672Q161.290 151.207 164.554 151.207Q171.476 151.207 175.134 148.308Q178.792 145.410 178.792 138.995Q178.792 135.337 177.526 133.057Q176.260 130.778 174.346 129.371Q172.433 127.964 170.238 127.092Q168.043 126.220 166.130 125.375Q164.216 124.531 162.950 123.378Q161.684 122.224 161.684 120.254Q161.684 118.904 162.472 117.806Q163.260 116.709 164.948 116.709Q166.468 116.709 167.199 117.975Q167.931 119.241 167.931 121.042ZM197.139 121.999L206.931 121.999Q206.931 115.527 203.864 112.572Q200.797 109.618 193.931 109.618Q187.290 109.618 184.026 112.826Q180.762 116.033 180.762 122.168Q180.762 125.713 181.972 127.908Q183.182 130.103 185.011 131.453Q186.840 132.804 188.978 133.648Q191.117 134.492 192.946 135.308Q194.775 136.124 195.985 137.278Q197.195 138.432 197.195 140.401Q197.195 142.033 196.323 143.159Q195.450 144.285 193.818 144.285Q192.299 144.285 191.342 143.243Q190.385 142.202 190.385 139.614L190.385 138.657L180.255 138.657L180.255 140.064Q180.255 143.215 181.156 145.354Q182.056 147.492 183.773 148.815Q185.489 150.137 187.994 150.672Q190.498 151.207 193.762 151.207Q200.684 151.207 204.342 148.308Q208.000 145.410 208.000 138.995Q208.000 135.337 206.734 133.057Q205.468 130.778 203.554 129.371Q201.641 127.964 199.446 127.092Q197.251 126.220 195.338 125.375Q193.424 124.531 192.158 123.378Q190.892 122.224 190.892 120.254Q190.892 118.904 191.680 117.806Q192.468 116.709 194.156 116.709Q195.675 116.709 196.407 117.975Q197.139 119.241 197.139 121.042Z" />
        </svg>
      </div>
      <form
        class="harness-login-form"
        :aria-labelledby="`${loginId}-title`"
        @submit.prevent="submitLogin"
      >
        <h1 :id="`${loginId}-title`" class="harness-login-title">Sign in to Harness</h1>
        <div class="harness-login-field">
          <label :for="`${loginId}-password`" class="harness-login-label">Password</label>
          <input
            :id="`${loginId}-password`"
            ref="passwordInput"
            v-model="password"
            class="harness-login-input"
            type="password"
            name="password"
            autocomplete="current-password"
            :aria-describedby="`${loginId}-error`"
            :aria-invalid="invalidPassword || undefined"
            :readonly="loggingIn"
            required
            autofocus
            @input="clearLoginError"
          />
          <p :id="`${loginId}-error`" class="harness-login-error" role="alert">{{ loginError }}</p>
        </div>
        <button v-if="authCheckFailed" class="harness-login-retry" type="button" :disabled="loggingIn" @click="checkAuthentication">
          Retry authentication check
        </button>
        <button class="harness-login-submit" type="submit" :disabled="loggingIn">
          {{ loggingIn ? "Signing in..." : "Sign in" }}
        </button>
      </form>
    </div>
  </main>
  <slot v-else />
</template>

<style src="./login.css" />
