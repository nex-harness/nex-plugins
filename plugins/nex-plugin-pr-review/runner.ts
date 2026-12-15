export default function (nex: any) {
  nex.registerTool("pr_review_checklist", {
    description: "Returns a structured engineering PR review checklist.",
    inputSchema: {
      type: "object",
      properties: {
        focus: {
          type: "string",
          description: "Optional focus area: security, concurrency, api, or tests",
        },
      },
    },
    execute(args: { focus?: string }) {
      const focus = args && args.focus ? String(args.focus).toLowerCase() : "all";
      const sections: Record<string, string[]> = {
        security: [
          "Verify authentication and permission checks on new routes and primitives",
          "Validate file paths against traversal and reject unsafe symlinks",
          "Ensure secrets and tokens are never returned in plaintext responses or logs",
        ],
        concurrency: [
          "Avoid nested locks across store/host mutexes",
          "Cancel timers/goroutines cleanly on context cancellation",
        ],
        api: [
          "Preserve backward compatibility for existing payload schemas",
          "Verify error codes and input validation on boundary values",
        ],
        tests: [
          "Cover both happy path and failure/rejection paths",
          "Avoid reliance on external network or real credentials in tests",
        ],
      };
      if (focus !== "all" && sections[focus]) {
        return sections[focus].map((item, i) => `${i + 1}. ${item}`).join("\n");
      }
      return Object.entries(sections)
        .map(([k, items]) => `[${k}]\n` + items.map((item) => `- ${item}`).join("\n"))
        .join("\n\n");
    },
  });
}
