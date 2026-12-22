<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/branding/commonplace-logo-white.svg">
    <img src="docs/branding/commonplace-logo.svg" alt="Commonplace" width="360">
  </picture>
</p>

<p align="center"><strong>A commonplace book for video.</strong></p>

For centuries readers kept commonplace books: notebooks where they copied the best passages from what they read, to keep and pass on. Commonplace does the same for YouTube. It turns a video into a recap you can skim, navigate and share, so you spend your time on what is worth watching.

Each recap has a short summary, the main takeaway, timestamped highlights, the video's sections with their key points, and a conclusion. It opens next to an embedded player, and every timestamp jumps the video to that moment.

## Install the skill

Install the Commonplace YouTube recap skill with the [Agent Skills CLI](https://skills.sh/docs/cli):

```sh
npx skills add pablosproject/commonplace --skill commonplace-youtube-recap
```

Use a managed plugin install when your agent supports it, or `skills.sh` when you want editable copied files. Pick one install path per agent to avoid duplicate skills.

### Agent-specific install options

<details>
<summary><strong>Claude Code</strong></summary>

```sh
claude plugin marketplace add pablosproject/commonplace
claude plugin install commonplace-video@commonplace
```

Installs the managed plugin from this repository marketplace.

</details>

<details>
<summary><strong>Codex</strong></summary>

```sh
codex plugin marketplace add pablosproject/commonplace
codex plugin add commonplace-video@commonplace
```

Installs the managed plugin from this repository marketplace.

</details>

<details>
<summary><strong>GitHub Copilot</strong> (CLI)</summary>

```sh
copilot plugin marketplace add pablosproject/commonplace
copilot plugin install commonplace-video@commonplace
```

Installs the managed plugin from this repository marketplace.

</details>

<details>
<summary><strong>Any other Agent Skills-compatible agent, or editable files</strong></summary>

Just use [skills.sh](https://www.skills.sh/).

```sh
npx skills add pablosproject/commonplace --skill commonplace-youtube-recap
```

Or copy the skill files manually. See the [skill README](plugin/skills/commonplace-youtube-recap/README.md#manual-installation) for common destinations, requirements and usage.

</details>

## How it works

1. **Generate a recap with your agent.** The [`commonplace-youtube-recap`](plugin/skills/commonplace-youtube-recap/README.md) agent skill runs the `commonplace` command from the [`commonplace-cli`](packages/commonplace-cli/README.md) package. The command downloads the transcript, the agent writes the recap, and the command validates it and turns it into a link.
2. **Open the returned link.** By default it is a [short link](docs/short-link.md): the recap is encrypted on your machine and stored until the link expires (15 days unless you choose otherwise), and the key stays in the link, so the server can't read it. Ask for a permanent link to get a long preview link instead (`link --public`), which holds the recap itself and is stored nowhere. Anyone with the full link can read the recap. See [sharing and privacy](docs/sharing.md) for the boundaries of local generation and link sharing.

3. **Save a copy in your browser.** Open the **+** menu in any recap page's header and choose **Save in this browser** to keep its complete contents in your local library. The homepage's **View your recaps** link opens your dedicated collection, sorted alphabetically by video title, even after a source link expires. Saving a manage link also preserves its management access. There is no account or backup; clearing site data removes saved recaps and credentials.

4. **Sync your library across devices (optional, in builds that enable it).** On the **Devices** page, linked from every page header, enable sync, then choose **Add a device** and open the pairing link or QR code on your other browsers. Saved recaps, their management access and playback positions then sync between them, encrypted so the server can't read them. Anyone with the pairing link can do the same, so keep it private. The online copy expires after 30 days without changes, and sync is not a backup. See [device sync](docs/device-sync.md).

## Development

Install dependencies, then run the web app:

```sh
npm install
npm run dev
```

The web app runs on `http://localhost:5173`.

Open a sample recap in the local web app:

```sh
npm run preview:link -- vS-gfLhxYDg
```

The script makes a long preview link, like `link --public`. This and the other test scripts are described in `scripts/README.md`.

Check and test everything:

```sh
npm run check
npm test
```

## Brand

The logo is black and white only. Logo, mark, wordmark and app-icon files are in [`docs/branding`](docs/branding/README.md).

## Project documentation

- [Architecture](docs/architecture.md): component responsibilities and shared contracts.
- [Sharing and privacy](docs/sharing.md): current behavior, decisions, and limitations.
- [Preview-link format](docs/preview-link.md): encoding, recap schema, and compatibility.
- [Device sync](docs/device-sync.md): pairing, sync rules, expiry and limits.
- [Coding conventions](CODE_STYLE.md): implementation and testing guidelines.
- [Glossary](GLOSSARY.md): project terminology.
