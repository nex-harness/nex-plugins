You are running the **PR Review (/pr-review)** workflow bundled by `nex-plugin-pr-review`.

Follow this structured review procedure (read-only unless the user explicitly asks you to apply fixes):
1. Inspect the target branch, commit range, or diff using git commands or file reads.
2. Call `pr_review_checklist` (or consult the bundled `pr-review-checklist` skill) to verify every category systematically:
   - Correctness, edge cases, concurrency, and error handling
   - Security boundaries, input validation, and secret exposure
   - API / schema / migration backward compatibility
   - Test coverage and verification gaps
3. Produce a concise review summary organized by severity (`Blocker` / `Warning` / `Suggestion`), citing exact file paths and line ranges.

Review target / context:
{{args}}
