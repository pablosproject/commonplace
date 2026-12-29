import { execFileSync } from "node:child_process";

const owner = "pablosproject";
const repository = `${owner}/commonplace`;
const project = "5";
const baseline = "f2ec86da74440c065420ced1289ab98caf63aa57";
const threshold = 5;

const audits = {
  coerenza: {
    title: "Coerenza di prodotto e contratti",
    checklist: [
      "Confronta comportamento e documentazione di skill, CLI, Worker e web sui flussi modificati.",
      "Cerca divergenze nei contratti condivisi, regole duplicate e regressioni per recap e link già condivisi.",
      "Per ogni divergenza indica dove è definito il comportamento atteso e dove non è rispettato.",
    ],
  },
  test: {
    title: "Sfoltire la suite di test",
    checklist: [
      "Cerca test ridondanti, legati a dettagli di implementazione o relativi a comportamenti non più rilevanti.",
      "Per ogni rimozione o accorpamento indica quale comportamento resta coperto e da quale test. Due test simili non sono duplicati se proteggono garanzie diverse.",
      "Per un comportamento obsoleto spiega perché non serve più verificarlo. Nessun obiettivo numerico.",
    ],
  },
  architettura: {
    title: "Stato dell’architettura della codebase",
    checklist: [
      "Usa `improve-codebase-architecture` e `codebase-design` per l’analisi. Per questo audit asincrono, sostituisci il report HTML e la fase interattiva con un commento sull’issue.",
      "Leggi il glossario, la documentazione architetturale e gli ADR pertinenti. Parti dalle aree con più modifiche recenti.",
      "Usa il deletion test per individuare moduli poco profondi. Indica opportunità con un vantaggio concreto per località, leva o testabilità e da quale partiresti. Non disegnare nuove interfacce in questo giro.",
    ],
  },
};

const auditKinds = ["coerenza", "test", "architettura"] as const;
type AuditKind = (typeof auditKinds)[number];
type AuditRange = { from: string; to: string };
type AuditIssue = AuditRange & {
  number: number;
  kind: string;
  state: string;
};

function main() {
  // Riprendi l’ultimo lotto se un tentativo si è fermato a metà.
  const issues = listAuditIssues();
  const latest = issues[0];
  const projectToken = process.env.AUDIT_PROJECT_TOKEN;

  if (latest) {
    const pending = queueBatch(latest, issues, projectToken);

    if (pending) {
      return;
    }
  }

  // Apri un nuovo lotto solo al raggiungimento della soglia.
  const from = latest?.to ?? baseline;
  const to = run("git", ["rev-parse", "HEAD"]);
  run("git", ["merge-base", "--is-ancestor", from, to]);
  const integrations = Number(
    run("git", ["rev-list", "--first-parent", "--count", `${from}..${to}`]),
  );

  if (integrations < threshold) {
    console.log(`${integrations}/${threshold} integrazioni: nessun audit.`);
    return;
  }

  queueBatch({ from, to }, [], projectToken);
}

function listAuditIssues(): AuditIssue[] {
  const rows = run("gh", [
    "api",
    "--method",
    "GET",
    `repos/${repository}/issues`,
    "--paginate",
    "-f",
    "creator=github-actions[bot]",
    "-f",
    "state=all",
    "-f",
    "per_page=100",
    "--jq",
    '.[] | select(.pull_request == null) | [.number, .state, ((.body // "") | split("\\n")[0])] | @tsv',
  ]);
  const marker =
    /^<!-- commonplace-audit:v1 (coerenza|test|architettura) ([0-9a-f]{40}) ([0-9a-f]{40}) -->$/;

  return rows
    .split("\n")
    .flatMap((row) => {
      const [number, state, firstLine] = row.split("\t");
      const match = marker.exec(firstLine ?? "");
      return match
        ? [
            {
              number: Number(number),
              state,
              kind: match[1],
              from: match[2],
              to: match[3],
            },
          ]
        : [];
    })
    .sort((a, b) => b.number - a.number);
}

function queueBatch(
  range: AuditRange,
  issues: AuditIssue[],
  projectToken: string | undefined,
) {
  if (!projectToken) {
    throw new Error("Configure the AUDIT_PROJECT_TOKEN repository secret.");
  }

  const projectEnv = { GH_TOKEN: projectToken };
  const login = run("gh", ["api", "user", "--jq", ".login"], projectEnv);
  if (login !== owner) {
    throw new Error(`AUDIT_PROJECT_TOKEN must authenticate as ${owner}.`);
  }

  const projectName = run(
    "gh",
    [
      "project",
      "view",
      project,
      "--owner",
      "@me",
      "--format",
      "json",
      "--jq",
      ".title",
    ],
    projectEnv,
  );
  let pending = false;

  for (const kind of auditKinds) {
    const existing = issues.find(
      (issue) =>
        issue.kind === kind &&
        issue.from === range.from &&
        issue.to === range.to,
    );

    if (existing?.state === "closed") {
      continue;
    }

    const url = existing
      ? `https://github.com/${repository}/issues/${existing.number}`
      : createIssue(kind, range);
    const status = run(
      "gh",
      [
        "issue",
        "view",
        url,
        "--json",
        "projectItems",
        "--jq",
        `.projectItems[] | select(.title == ${JSON.stringify(projectName)}) | (.status.name // "unset")`,
      ],
      projectEnv,
    );

    if (status && status !== "unset") {
      pending ||= [
        "Ready for agent",
        "In progress",
        "Needs your input",
      ].includes(status);
      continue;
    }

    if (!status) {
      run(
        "gh",
        ["project", "item-add", project, "--owner", "@me", "--url", url],
        projectEnv,
      );
    }

    run(
      "gh",
      [
        "project",
        "item-edit",
        project,
        "--owner",
        "@me",
        "--url",
        url,
        "--field",
        "Status",
        "--value",
        "Ready for agent",
      ],
      projectEnv,
    );
    pending = true;
    console.log(`Ready for agent: ${url}`);
  }

  return pending;
}

function createIssue(kind: AuditKind, { from, to }: AuditRange) {
  const { title, checklist } = audits[kind];
  const comparison = `https://github.com/${repository}/compare/${from}...${to}`;
  const body = [
    `<!-- commonplace-audit:v1 ${kind} ${from} ${to} -->`,
    `Analizza le modifiche su \`master\` nell’[intervallo ${from.slice(0, 7)}…${to.slice(0, 7)}](${comparison}). Usa \`${to}\` come revisione finale.`,
    checklist.map((item) => `- ${item}`).join("\n"),
    "**Consegna:** pubblica un commento con lo SHA verificato e al massimo tre rilievi, ciascuno con evidenza, impatto e prossimo passo. Se non emerge nulla, dillo. Non modificare file e non aprire PR. Dopo il report, sposta l’issue in **In review**.",
  ].join("\n\n");

  return run("gh", [
    "issue",
    "create",
    "--repo",
    repository,
    "--title",
    `Audit: ${title}`,
    "--body",
    body,
  ]);
}

function run(command: string, args: string[], env?: Record<string, string>) {
  return execFileSync(command, args, {
    encoding: "utf8",
    env: { ...process.env, AUDIT_PROJECT_TOKEN: undefined, ...env },
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

main();
