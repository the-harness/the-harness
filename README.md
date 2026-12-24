# Harness

[Source](https://github.com/the-harness/the-harness) · [License](./LICENSE)

## Install from source

On macOS or Linux, use Git, Node.js 26, and pnpm 12.21.0 (`npm install --global pnpm@12.21.0`).

```sh
git clone https://github.com/the-harness/the-harness.git
cd the-harness
pnpm install --frozen-lockfile
pnpm start
```

Open the URL printed in the terminal, configure your provider in the page, and start a chat.

## Desktop app (Windows x64)

```sh
pnpm build:desktop
pnpm package:desktop
```

Outputs the installer to `dist/desktop/Harness Setup <version>.exe`.

## Feedback

Report bugs or share feedback in [GitHub Issues](https://github.com/the-harness/the-harness/issues).
