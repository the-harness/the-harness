import { createApp, h, ref } from "vue";
import { ImageLightbox } from "@harness/ui-components-base";

const url =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==";
const images = [{ url, filename: "first.png" }, { url, filename: "second.png" }];

createApp({
  setup() {
    const index = ref(-1);
    return () => [
      h("button", { type: "button", onClick: () => (index.value = 0) }, "Preview images"),
      h(ImageLightbox, {
        images,
        index: index.value,
        "onUpdate:index": (value: number) => (index.value = value),
        onClose: () => (index.value = -1),
      }),
    ];
  },
}).mount("#app");
