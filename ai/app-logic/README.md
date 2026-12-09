# SOS app-logic

Rules specific to SOS. They win over the general files one level up (`../`). `conventions.md` is always loaded; read the rest when the task touches the area.

| Task touches | Read |
| --- | --- |
| Any code | `conventions.md` |
| Notifications or push | `fcm-notifications.md` |
| Livewire components | `livewire-services.md` |
| Any new or redesigned screen, Blade view or UI component | `design-system.md` |
| Service or bid statuses, transitions, permissions, assignment | `app/Core/Docs/dev/service_flow.md` (update it in the same change) |
| Exclusive suppliers | `app/Core/Docs/dev/supplier_exclusive_flow.md` |
| Digital signature | `app/Core/Docs/dev/auco-firma-digital.md` |
| External integrations and API | `app/Core/Docs/dev/integrations_requirements_api.md` |

Keep this table current: every new file needs one row saying when to read it.
