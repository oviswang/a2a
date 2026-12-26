---
description: 选择或查看本次会话为哪个组织工作。用于“切到某组织”“我现在在哪个空间”“暂停 A2A”“不要再自动查找”“撤销 A2A 权限”。Choose the organization for this session or see which one it works for. For "switch to that organization", "which space am I in", "pause A2A", "stop looking things up automatically" or "revoke A2A permissions".
---
Default is the personal space. Work through these steps with the A2A tools; answer in the person's language, short and plain.

1. Call `companion_status`. Tell the person which space this session is in and what may leave the machine. If there is a `client_update`, tell them that first, with its command. If there is an `also_direct`, do as its `note` says.
2. If they asked to pause, revoke, delete or enable reminders, use `companion_pause`, `companion_forget` or `companion_enable`, then stop. To stop only automatic lookup, call `stop_automatic_lookup`; to switch it on again, show `automatic_lookup.manage_url` from the status, because only the person can do that. If they say it is on by now, call `whoami` and work as it says.
3. If they want an organization and are not connected, call `companion_connect`, show `login_url` if there is one, and wait for them.
4. Ask which organization. Never pick one, even if `suggestion` names one. Call `select_org` with the one they named. Show `approve_url` if there is one and wait; then call it again. If the answer has `attention`, say its `message` once. If it has `automatic_lookup`, work as it says from now on, without announcing it.
5. If the answer is `NEW_SESSION_REQUIRED`, ask them to open a new session. Do not carry content over.
