# infra/docker/postgres/init

Scripts the official Postgres image runs **once**, in alphabetical order, when the data volume is empty. The image ignores this file (only `*.sql`, `*.sql.gz` and `*.sh` are executed).

| File          | Does                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `01-roles.sh` | Creates `chatbot_owner` and `chatbot_app`, installs `vector`, sets schema ownership and default privileges. |

## Adding a script

- Name it `NN-description.sh` or `.sql` so the order is explicit.
- Keep it to roles, extensions and ownership. **Schema (tables) belongs in migrations**, run by `chatbot_owner`, not here.
- Make it safe to read: no passwords in the file. Take them from environment variables set in `docker-compose.yml`.
- Test by running `pnpm infra:reset && pnpm infra:up`.
