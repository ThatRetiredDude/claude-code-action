import {
  ACCUMULATE_DELIMITER,
  parseClaudeArgsToExtraArgs,
} from "../../../base-action/src/parse-sdk-options";

// Flags whose values make up the allowed-tools list.
// Include both camelCase and hyphenated variants for CLI compatibility.
const ALLOWED_TOOLS_FLAGS = new Set(["allowedTools", "allowed-tools"]);

/**
 * Strip comment lines from a shell argument string.
 * Lines whose first non-whitespace character is `#` are removed entirely.
 * Mirrors stripShellComments in base-action/src/parse-sdk-options.ts.
 */
export function stripShellComments(input: string): string {
  return input
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
}

/**
 * Parse the list of allowed tool names from a user-provided claude_args string.
 *
 * This is used to decide which GitHub MCP servers to install and to warn about
 * uncovered Bash rules on untrusted PRs. It reuses parseClaudeArgsToExtraArgs
 * and supports both space-separated (`--allowedTools ...`) and inline `=`
 * (`--allowedTools=...`, `--allowed-tools=...`) syntax so it stays in agreement
 * with the CLI and parseDeniedBashPatterns().
 */
export function parseAllowedTools(claudeArgs: string): string[] {
  if (!claudeArgs?.trim()) return [];

  const tools: string[] = [];
  const seen = new Set<string>();

  for (const [key, value] of Object.entries(
    parseClaudeArgsToExtraArgs(claudeArgs),
  )) {
    const [flag, inlineValue] = key.split(/=(.*)/s);
    if (!flag || !ALLOWED_TOOLS_FLAGS.has(flag)) continue;

    for (const raw of [inlineValue ?? "", value ?? ""]) {
      if (!raw) continue;
      for (const part of raw.split(ACCUMULATE_DELIMITER)) {
        for (const tool of part.split(",")) {
          const trimmed = tool.trim();
          if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            tools.push(trimmed);
          }
        }
      }
    }
  }

  return tools;
}

/**
 * The patterns of the `Bash(...)` deny rules in a claude_args string. It reads the
 * arguments the same way as the code that passes them to the CLI, including the
 * `--disallowedTools=...` form, so it sees every rule the CLI receives.
 */
export function parseDeniedBashPatterns(claudeArgs: string): string[] {
  const values = Object.entries(parseClaudeArgsToExtraArgs(claudeArgs)).flatMap(
    ([key, value]) => {
      const [flag, inlineValue] = key.split(/=(.*)/s);
      return flag === "disallowedTools" || flag === "disallowed-tools"
        ? [inlineValue ?? "", value ?? ""]
        : [];
    },
  );
  const patterns = values.flatMap((value) => [
    // Whole rules, whose own text can hold parentheses: Bash(git add "app/(auth)/*").
    ...value
      .split(ACCUMULATE_DELIMITER)
      .flatMap((part) => part.match(RULE) ?? [])
      .flatMap((rule) => rule.trim().match(/^Bash\((.*)\)$/)?.[1] ?? []),
    // Also whatever looks like a rule, so that one the CLI can't read still denies.
    ...[...value.matchAll(/Bash\(([^)]*)\)/g)].map((match) => match[1]!),
  ]);
  return [...new Set(patterns)];
}

/**
 * One rule in a list. Like the CLI, it ends at a comma or space outside parentheses,
 * where any `)` ends the parentheses.
 */
const RULE = /(?:\([^)]*\)?|[^ ,(])+/g;

/**
 * The deny rules a wrapper needs so a workflow's rules for the command it runs still
 * apply: all of it for a rule that covers every use, otherwise each narrower form, so
 * `git add -A:*` becomes `<wrapper> -A:*`.
 */
export function wrapperDenyRules(
  patterns: string[],
  command: string,
  wrapper: string,
): string[] {
  if (deniesCommand(patterns, command)) return [`Bash(${wrapper}:*)`];
  return patterns
    .filter((pattern) => pattern.startsWith(`${command} `))
    .map((pattern) => `Bash(${wrapper}${pattern.slice(command.length)})`);
}

/**
 * Whether a Bash deny pattern covers every use of a command. Narrower patterns,
 * such as `git commit --amend:*`, don't count.
 */
export function deniesCommand(patterns: string[], command: string): boolean {
  return patterns.some((pattern) => {
    const escape = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    const toRegex = (glob: string) => glob.split("*").map(escape).join(".*");
    const source = pattern.endsWith(":*")
      ? `${toRegex(pattern.slice(0, -2))}( .*)?`
      : toRegex(pattern);
    return new RegExp(`^${source}$`, "s").test(`${command} \0`);
  });
}
