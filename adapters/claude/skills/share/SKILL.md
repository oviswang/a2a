---
description: 把本人选中的一段经验、纠错或反例整理好，先在本机预览，本人确认后再提交给一个组织。用于“整理这条经验”“把这个分享给组织”“只留在我这里”。Prepare one piece of know-how, a correction or a counterexample that the person chose, and submit it to one organization once they confirm. For "write down what we learned", "share this with the organization" or "keep this to myself".
---
1. Ask which fragment to use, unless the person already pointed at one or just said yes to your offer to keep one method. Use only that. Do not re-read the conversation, logs or files to add more.
2. For a correction, call `companion_preview` with `correction` to get the changed rule. Then write a short title and the reusable rule with its limits, and call `companion_preview` with `arguments` exactly as you would send them. For a SKILL.md the person selected, pass its text as `skill_md`; show them what `dropped` lists, take what `still_needed` names from the file or the work, and ask only for what you cannot know from there instead of making it up.
3. If they already said to share it, go on to 4 without another question: they read the exact content and decide when it is about to leave. Otherwise show the preview and offer three choices: keep it on this machine, share it with the selected organization, or stop.
   - Keep it: call `companion_keep_local`. Stop: do nothing. Neither tells anyone.
   - Share: if no organization is selected, ask which one and use the `space` skill first.
4. Call `prepare_share` with the same content; on a change, what you leave out stays as it is. The person is asked once to let exactly that content leave. Checking for duplicates with `discover_candidates` is a separate choice; ask before using it.
5. On `yes_in_chat` do as `next` says, without a page. Otherwise show `confirm_url` and wait. Only the person can approve there. Then call `commit_share` with the `intent_id`.
6. Say what the receipt says: it is in force for colleagues, or it waits for whoever looks after it.
