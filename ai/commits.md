# Commits and integration descriptions

General rules for any project. Write the text in the team's language; keep commands, variable names and paths verbatim.

## Commit messages

- Use Conventional Commits: `type(scope): summary`. Types: `feat`, `fix`, `refactor`, `perf`, `docs`, `test`, `build`, `ci`, `chore`.
- Summary in the imperative, lowercase, at most 72 characters. It says what changed.
- Add a body only when the reason is not obvious. Mark a breaking change with `BREAKING CHANGE:` in the body.
- One work unit per commit: code, tests and docs together. A high-risk change gets its own commit.
- No AI attribution and no `Co-Authored-By` trailers unless the project requires them.
- If the agent cannot commit, it proposes the message and the human commits.

## Integration description (PR or merge request)

Use this structure, in this order:

1. **Opening sentence:** what is integrated, into which branch, and what it enables for the user.
2. **Change bullets:** one per behavior, in user-facing wording. No file names, no implementation detail.
3. **Ticket link.**
4. **Deployment notes**, only the ones that apply (see below).
5. **Environment:** only when the change must reach a specific environment besides the release. If it goes only to the release, leave this line out.
6. **Priority.**

### Deployment notes

Add one bullet per item that someone must do for the change to work. Omit the ones that do not apply; never write "none" or "n/a".

- **Migration:** the exact command to run and why.
- **Environment variable:** the name and what value it needs, and where to set it.
- **Command:** any seeder, backfill, cache clear or reindex to run after deploy, verbatim.
- **Queue or worker restart:** say yes and name the logic that changed.
- **Other manual step:** feature flag, permission, external configuration.

### Template

```
<One sentence: what is integrated into <branch> and what it enables.>

* <Change 1, as behavior>
* <Change 2, as behavior>
* <Ticket URL>
* Migration: run `<command>` because <reason>
* Environment variable: add `<NAME>` (<what value>) in <where>
* Command: run `<command>` after deploy because <reason>
* Queue restart: yes, because <logic that changed>
* Environment: <environment>
* Priority: <Low | Medium | High>
```

Delete every line of the template that does not apply.
