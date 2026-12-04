# Harness

[Source preview v0.1.0-preview.1](https://github.com/the-harness/the-harness/tree/v0.1.0-preview.1) · [License](./LICENSE)

## Install from source

On macOS or Linux, use Git, Node.js 26, and pnpm 12.21.0 (`npm install --global pnpm@12.21.0`).

```sh
git clone --branch v0.1.0-preview.1 --single-branch https://github.com/the-harness/the-harness.git
cd the-harness
pnpm install --frozen-lockfile
pnpm run build:web
```

## Send your first message

Create a [DeepSeek API key](https://platform.deepseek.com/api_keys). In Bash or Zsh, run the following from the checkout and paste your key when prompted.

```bash
(
  unset ANTHROPIC_AUTH_TOKEN DEEPSEEK_BASE_URL DEEPSEEK_CATALOG_URL
  printf 'DeepSeek API key: '
  IFS= read -rs DEEPSEEK_API_KEY
  printf '\n'
  DEEPSEEK_API_KEY="$DEEPSEEK_API_KEY" HOST=127.0.0.1 PORT=3000 \
    HARNESS_CHAT_DB="$PWD/.harness/chat.db" pnpm start
)
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) and sign in with the `Harness login password` printed in the terminal. Start a chat and send a message with DeepSeek Flash.

## Data and feedback

The command above stores chats and workspace metadata in `.harness/chat.db` in the checkout. The browser stores its interface preferences locally.

Report bugs or share feedback in [GitHub Issues](https://github.com/the-harness/the-harness/issues).
