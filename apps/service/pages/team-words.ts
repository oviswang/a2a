/** The words of the page of the A2A.FUN team, in the two languages that the team reads. No catalogue is asked for them, see scripts/texts.ts. */
const REPOSITORY = 'oviswang/a2a'
export interface Order { goal: string; limit: string; commit: string | undefined; security: boolean }
interface Results { tasks: number; tried: number; confirmed: number; cameBack: number; hours: number; share: number }

const zh = {
  line: (n: number) => `反馈：${n} 份等你处理`, act: (n: number) => `处理 ${n} 份反馈`, title: '给 A2A.FUN 团队的反馈', back: '回到列表',
  above: '这里不显示是谁写的。请不要复制、截图或翻译原文：我们答应过不把它交给 AI 服务。', nothing: '现在没有等你处理的反馈。', over: '不用再做别的，可以关闭这个页面。',
  left: (n: number) => `还有 ${n} 份反馈等你决定`, place: (i: number, n: number) => `第 ${i} 份，共 ${n} 份`, how: '这份要怎么处理？', earlier: '看上一份', nextOne: '先看下一份', to: (n: number) => `先看反馈（${n} 份）`,
  leads: { work: '交给 Claude Code 去改', example: '请对方再补充', no: '告诉对方这次不改' },
  running: (commit: string) => `现在运行的版本：${commit}`, unknown: '服务不知道自己运行的是哪个版本。', accepting: '反馈功能开着。', notAccepting: '反馈功能关着，现在没有人能写来：PLATFORM_FEEDBACK 不是 on。',
  security: '安全问题', securityBelow: '修好之前，不要在公开的地方提到它。',
  stop: '停下工作', stopTitle: '有反馈撤回了，请停下或核对', stopAll: (task: string) => `任务 ${task} 的反馈都撤回了。请停下，关掉草稿 PR。`, stopSome: (task: string, n: number, left: number) => `任务 ${task} 有 ${n} 份反馈撤回了，还剩 ${left} 份。请重读任务，看它是否还站得住，去掉只来自撤回那份的内容。`, stopped: '已停下／已核对',
  live: '上线了吗？', liveTitle: (task: string) => `任务 ${task} 上线了吗？`, others: (n: number) => `正在做的任务（${n}）`, liveBelow: '合并了还没发布，或者还关在开关后面，都不算上线。只改网站的，请先打开网页看一眼。', task: (task: string, n: number) => `任务 ${task}，${n} 份反馈`, hours: '一共花了几小时（可以不填）', isLive: '已上线', notYet: '还没有', later: '留着。上线以后，再来按“已上线”。', notLive: '返回，还没有上线', drop: '没有重现、决定不做，或者任务的文字丢了…',
  really: '确实上线了吗？', sameVersion: '从开始处理到现在，服务的版本没有变过。改动只在网站上，或者不用发布服务就生效，才按“确认已上线”。', noVersion: '服务不知道自己的版本，没法核对。你看过确实上线了，才按“确认已上线”。', sure: '确认已上线', told: '写反馈的人会看到“已上线”，并请他们再试一次。',
  released: '已上线（最近 7 天）', releasedLine: (task: string, day: string) => `任务 ${task}，${day}`, slip: '按错了，改回“正在处理”',
  rewrite: '重新写任务', again: '还是不对', againLine: (task: string) => `任务 ${task} 上线后，本人说还是不对`, fresh: '新的',
  kinds: { problem: '故障', idea: '想法', security: '安全问题' } as Record<string, string>, expected: '应该怎样', follows: (day: string) => `接着 ${day} 的那一份`,
  several: '把说同一件事的放在一起处理…', about: '关于这一页',
  first: (n: number) => `共 ${n} 份，这里先列出 50 份。`, together: '同一件事可以一起勾选。没有勾选的会留到下周。', work: '开始处理', example: '要个例子', no: '这次不改',
  none: '请先勾选。', chosen: (n: number, several: boolean) => `选了 ${n} 份，来自${several ? '几个人' : '一个人'}。`, severalOrgs: '来自几个组织。',
  exampleTitle: '请他们再举一个例子', noTitle: '这次不改', note: '给他们的一句话（可以不写）', noteBelow: '他们会看到这句话。不要照抄反馈里的话。', reads: { more_needed: '发出以后，他们会看到“还需要一个例子”。', declined: '发出以后，他们会看到“这次不改”。' } as Record<string, string>, noteSeveral: '选中的每个人都会看到同一句话。不要写只来自其中一份的内容。', send: '发出', return: '返回',
  planTitle: '写下要改什么', planAbove: '下一步会按你写的，拟好一段给 Claude Code 的任务。现在还没有记录任何事。', goal: '现在怎样，应该怎样？用你自己的话写。', limit: '最多花几小时？', secret: '改动公开以后，别人可能会知道怎么利用一个还没修好的漏洞', signedIn: '登录 12 小时后失效。那时这一页会说没有这个页面，写了还没有发出的文字也没有了。请从“等你处理的事”重新进来。', noBack: '要返回，请按页面上的按钮。手机的返回键和重新载入会丢掉写的内容。', next: '下一步：看任务',
  copied: (run: string) => `这一段和反馈里的话一样，请换成你自己的话：“${run}”`, entry: '请写出现在怎样、应该怎样，时间写 1 到 99 的整数。', badHours: '小时数请写成数字，例如 3 或 2.5。',
  weekFull: '这周已经开始了三项。请留到下周一。例外：改动公开以后会暴露漏洞的，勾选下面那一项，现在就能继续。', securityFull: '这周的安全任务编号已经用完。先处理已经开始的。', changed: '刚刚有变化，这次没有写入。请重新看一遍。',
  lookTitle: '看一遍任务', orderTitle: '把任务交给 Claude Code', orderAbove: '没有问题，就按“记下，去复制任务”。按过以后，写反馈的人会看到“正在处理”。', written: (task: string) => `已记下：任务 ${task}`, paste: '复制以后，在 Claude Code 里新开一个对话，贴进去。', copiedNext: '已复制。现在在 Claude Code 里新开一个对话，贴进去。', writtenAbove: '离开这一页以后，任务的文字不再保留。',
  rewritten: (task: string) => `这是任务 ${task} 重新写的文字。编号没有变，写反馈的人看到的也没有变。以前那一份如果已经贴进 Claude Code，就不要再开第二个对话。`, rewriting: '这里不改动任何记录，编号也不变。',
  already: (task: string) => `这几份已经是任务 ${task}。如果不是你刚才按的，就是团队里别人开始的：请先问一声，不要再贴一次。`, orderSecurity: '这是安全任务。不要推送到公开的仓库，用 GitHub 的私密安全公告。', copy: '复制任务', isCopied: '已复制', start: '记下，去复制任务', edit: '返回修改',
  answered: (n: number) => `已经答复的（${n}）`, lastAnswer: { more_needed: '上次的答复：还需要一个例子', declined: '上次的答复：这次不改' } as Record<string, string>,
  results: '上线以后的结果', figures: (f: Results) => `上线满 14 天的任务：${f.tasks}。有人再试过：${f.tried}。有人说好了，也没有人说还是不对：${f.confirmed}，占全部的 ${f.share}%。又说还是不对的：${f.cameBack}。一共花了 ${f.hours} 小时。没有人试过的也算在全部里，不算好了。“好了”可能是智能体转告的。`, noFigures: '还没有上线满 14 天的任务，所以没有比例。',
  order: ({ goal, limit, commit, security }: Order) => `在 ${REPOSITORY} 工作，从 origin/main 的最新提交开始，用单独的工作树。${commit ? `线上现在运行的是 ${commit}。` : ''}先读 CONTRIBUTING.md、SECURITY.md、docs/ARCHITECTURE.md。
这次对话不要使用任何连接器，不登录生产环境。
目标：${goal}
上限：${limit} 小时。
第一步，不改代码：编一个新的虚构例子，写一个现在会失败的测试。不失败，就回答“没有重现”并停下。
  然后给我一张卡：影响谁；失败的证据；别的可能原因；最小改动；什么情况下不该改；怎样退回。等我说“改”。
第二步：只做最小改动。没有我另外说明，不改 .github/、package.json、package-lock.json、scripts/operator.sh、登录和权限，不删除也不放宽现有测试，不增加依赖。
  运行 npm run typecheck、npm run check:deps、make test-isolation、make test。不能运行的写 BLOCKED。
第三步：${security ? '不推送。把补丁和说明交给我，我放进 GitHub 的私密安全公告。' : '开一个草稿 PR；没有推送权限就给出本地补丁。不合并，不发布。'}
分支、提交、测试名和日志只写行为，不写“有用户反馈”，也不写任务编号。`,
}
const en: typeof zh = {
  line: (n) => `Feedback: ${n} waiting for you`, act: (n) => (n === 1 ? 'Deal with 1 report' : `Deal with ${n} reports`), title: 'Feedback for the A2A.FUN team', back: 'Back to the list',
  above: 'Who wrote it is not shown. Please do not copy, photograph or translate the texts: we promised that no AI service gets them.', nothing: 'No feedback is waiting for you.', over: 'Nothing more to do. You can close this page.',
  left: (n) => (n === 1 ? '1 report to decide on' : `${n} reports to decide on`), place: (i, n) => `Number ${i} of ${n}`, how: 'What should happen with this one?', earlier: 'See the one before', nextOne: 'See the next one first', to: (n) => `See the feedback first (${n})`,
  leads: { work: 'Claude Code gets the order to change it', example: 'The person is asked to say more', no: 'The person is told that it stays as it is' },
  running: (commit) => `Running now: ${commit}`, unknown: 'The service does not know which version it is running.', accepting: 'New feedback is accepted now.', notAccepting: 'New feedback is not accepted now: PLATFORM_FEEDBACK is not on.',
  security: 'Security problems', securityBelow: 'Do not mention it in public until it is fixed.',
  stop: 'Stop the work', stopTitle: 'Feedback was taken back: stop or check', stopAll: (task) => `All feedback behind task ${task} was taken back. Stop the work and close the draft pull request.`, stopSome: (task, n, left) => `Feedback behind task ${task} was taken back: ${n}. Left: ${left}. Read the task again, see whether it still stands, and drop what came only from what was taken back.`, stopped: 'Stopped / Checked',
  live: 'Is it live?', liveTitle: (task) => `Is task ${task} live?`, others: (n) => `Tasks being worked on (${n})`, liveBelow: 'Merged but not released, or still behind a switch that is off, is not live. For a change on the website, look at the page first.', task: (task, n) => `Task ${task}, feedback: ${n}`, hours: 'Hours in all (optional)', isLive: 'It is live', notYet: 'Not yet', later: 'It stays here. Come back once it is live.', notLive: 'Back, it is not live yet', drop: 'Not reproduced, not to be done, or the order got lost…',
  really: 'Is it really live?', sameVersion: 'The service has not been released since the work began. Confirm only if the change is on the website alone or needs no release of the service.', noVersion: 'The service does not know its version, so this cannot be checked. Confirm only if you have seen that it is live.', sure: 'Yes, it is live', told: 'Whoever wrote it reads that it is live and is asked to try again.',
  released: 'Live (last 7 days)', releasedLine: (task, day) => `Task ${task}, ${day}`, slip: 'That was a slip, back to “being worked on”',
  rewrite: 'Write the order again', again: 'Still not right', againLine: (task) => `After task ${task} went live, the person said it is still not right`, fresh: 'New',
  kinds: { problem: 'Problem', idea: 'Idea', security: 'Security problem' }, expected: 'What should have happened', follows: (day) => `Goes with the one of ${day}`,
  several: 'Put those about the same thing together…', about: 'About this page',
  first: (n) => `${n} in all. These are the first 50.`, together: 'Tick the ones about the same thing together. What you do not tick stays for next week.', work: 'Work on it', example: 'Ask for an example', no: 'Not now',
  none: 'Tick something first.', chosen: (n, several) => `Chosen: ${n}, from ${several ? 'several people' : 'one person'}.`, severalOrgs: 'From several organizations.',
  exampleTitle: 'Ask for another example', noTitle: 'Not for now', note: 'A sentence for them (optional)', noteBelow: 'They read this sentence. Do not copy words from the feedback.', reads: { more_needed: 'Once you send it, they read that another example is needed.', declined: 'Once you send it, they read that it will not be changed for now.' }, noteSeveral: 'Everybody chosen reads the same sentence. Write nothing that comes from only one of them.', send: 'Send it', return: 'Back',
  planTitle: 'Say what to change', planAbove: 'The next step turns it into an order for Claude Code. Nothing is noted so far.', goal: 'What happens now, and what should happen? In your own words.', limit: 'At most how many hours?', secret: 'Once the change is public, others could learn how to use a hole that is not fixed yet', signedIn: 'Your sign-in ends after 12 hours. This page then says that it does not exist, and what you wrote and did not send is lost. Come back through “Waiting for you”.', noBack: 'To go back, use the buttons on the page. The Back button of the phone and reloading lose what you wrote.', next: 'Next: see the order',
  copied: (run) => `This passage is the same as in the feedback. Please use your own words: “${run}”`, entry: 'Say what happens now and what should happen, and give whole hours from 1 to 99.', badHours: 'Give the hours as a number, such as 3 or 2.5.',
  weekFull: 'Three have been started this week. Leave it until next Monday. The exception is a change that would show others a hole once it is public: tick the box below to go on now.', securityFull: 'This week\'s numbers for security tasks are used up. Finish the ones that were started.', changed: 'Something just changed, and nothing was written. Please look again.',
  lookTitle: 'Read the order once', orderTitle: 'Give the order to Claude Code', orderAbove: 'If it is right, press “Note it, then copy the order”. Whoever wrote the feedback then reads that it is being worked on.', written: (task) => `Noted: task ${task}`, paste: 'After copying, start a new conversation in Claude Code and paste it there.', copiedNext: 'Copied. Now start a new conversation in Claude Code and paste it there.', writtenAbove: 'Once you leave this page, the text of the order is not kept.',
  rewritten: (task) => `This is the order of task ${task}, written again. Its number is the same, and nothing changed for whoever wrote the feedback. If the earlier one is in Claude Code already, do not start a second conversation.`, rewriting: 'This changes no record, and the number stays the same.',
  already: (task) => `These already are task ${task}. If it was not you who just pressed, somebody else of the team started it: ask first, and do not paste it again.`, orderSecurity: 'This is a security task. Do not push it to the public repository. Use a private security advisory on GitHub.', copy: 'Copy the order', isCopied: 'Copied', start: 'Note it, then copy the order', edit: 'Go back and change',
  answered: (n) => `Answered (${n})`, lastAnswer: { more_needed: 'Last answer: another example', declined: 'Last answer: not for now' },
  results: 'Results after release', figures: (f) => `Tasks live for at least 14 days: ${f.tasks}. Tried again: ${f.tried}. Somebody says it works and nobody says it does not: ${f.confirmed}, ${f.share}% of all. Came back: ${f.cameBack}. Hours: ${f.hours}. Those that nobody tried count among all, not as working. “It works” may have been passed on by an agent.`, noFigures: 'No task has been live for 14 days yet, so there is no rate.',
  order: ({ goal, limit, commit, security }) => `Work in ${REPOSITORY}, from the latest commit of origin/main, in a worktree of its own. ${commit ? `Running live now is ${commit}. ` : ''}First read CONTRIBUTING.md, SECURITY.md and docs/ARCHITECTURE.md.
Use no connectors in this conversation, and do not sign in to production.
Goal: ${goal}
Limit: ${limit} hours.
Step 1, change no code: invent a new example and write a test that fails now. If it does not fail, answer "not reproduced" and stop.
  Then give me a card: who is affected; the evidence of the failure; other possible causes; the smallest change; when it should not be changed; how to go back. Wait until I say "change it".
Step 2: make only the smallest change. Unless I say otherwise, do not touch .github/, package.json, package-lock.json, scripts/operator.sh, sign-in or rights, do not remove or loosen any existing test, and add no dependency.
  Run npm run typecheck, npm run check:deps, make test-isolation and make test. Write BLOCKED for what cannot run.
Step 3: ${security ? 'do not push. Give me the patch and the explanation; I put them into a private security advisory on GitHub.' : 'open a draft pull request; without the right to push, hand over a local patch. Do not merge, do not release.'}
Branch, commits, test names and logs describe the behaviour only. Do not write that a user reported it, and no task number.`,
}
export const TEAM = { zh, en }
