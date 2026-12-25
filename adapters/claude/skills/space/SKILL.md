---
description: 选择或查看本次会话为哪个组织工作。用于“切到某组织”“我现在在哪个空间”“暂停 A2A”“撤销 A2A 权限”。
---
Default is the personal space. Work through these steps with the A2A tools; answer in short, plain Chinese.

1. Call `companion_status`. Tell the person which space this session is in and what may leave the machine.
2. If they asked to pause, revoke, delete or enable reminders, use `companion_pause`, `companion_forget` or `companion_enable`, then stop.
3. If they want an organization and are not connected, call `companion_connect`, show `login_url` if there is one, and wait for them.
4. Ask which organization. Never pick one, even if `suggestion` names one. Call `select_org` with the one they named. Show `approve_url` if there is one and wait; then call it again. If the answer has `attention`, say its `message` once.
5. If the answer is `NEW_SESSION_REQUIRED`, ask them to open a new session. Do not carry content over.
