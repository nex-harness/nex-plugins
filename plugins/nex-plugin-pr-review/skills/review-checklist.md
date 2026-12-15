# PR Review Checklist

- **Correctness & Edge Cases**: Check nil/empty inputs, boundary conditions, error propagation, and resource cleanup (`defer` / `Close`).
- **Concurrency & State**: Verify lock ordering, race safety, and idempotency on retries/restarts.
- **Security**: Confirm auth/permission checks, path traversal sanitization, and zero secret leakage in responses or logs.
- **Tests**: Ensure new behavior and failure paths have deterministic unit or integration tests.
