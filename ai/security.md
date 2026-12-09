# Security

Apply this list to every change that touches input, data or access. It is based on the OWASP Top 10.

1. **Validate all external input at the boundary** (type, length, format, allowlist). Never trust client data.
2. **Authorize on the server on every access, deny by default,** and check that the user owns the resource requested. Hiding a button is not access control.
3. **Parameterized queries.** Never build SQL, shell commands, paths or templates by concatenating input.
4. **Encode output for its context** (HTML, URL, JSON) to prevent script injection.
5. **Secrets in environment variables or a secrets manager,** never in code, logs or error messages.
6. **Passwords with a slow, salted hash** from a recognized library. Do not invent cryptography.
7. **Least privilege** for users, tokens, database permissions and service credentials.
8. **Generic errors to the user;** detail goes to internal logs, without sensitive data.
9. **Where applicable, protect against CSRF, SSRF and dangerous file uploads** (validate type and size, store outside the public root).
10. **Rate-limit** authentication and expensive endpoints; use HTTPS and safe defaults.
11. **Dependencies:** pin versions, check for known vulnerabilities and update the critical ones.

If you spot a gap outside the task's scope, report it; do not fix it unless asked. *Why: a security flaw is usually invisible until someone exploits it.*
