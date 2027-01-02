# Known limits

- Rate limits live in the memory of one process, so only one instance can run.
- On the smallest database size (0.1 core, 256 MB) reading and searching often take more than a second, even in small organizations, and get much slower with more than about 20 people at once. Measured on our own machine only, see [the load test](../reports/load.md).
- Used confirmations keep a row without its text, and these rows are never deleted. Lookups and `list_submissions` get noticeably slower from about 100,000 of them.
- Storage use is counted about once an hour, so an organization can briefly go over its limit.
- A malicious program on your own computer can pose as the A2A Companion when it asks for access. The page explains what that would mean and you decide, but it cannot tell the difference.
- Some rare steps have no page yet and need the A2A Companion. They are listed [below](#what-needs-the-a2a-companion-for-now). An owner without it cannot pause writes or exports in an emergency; the operator can stop writes, but only for every organization at once.
- An organization cannot require that its members read a text on their own computer before it is sent. That happens only with the A2A Companion, and using it is an agreement among the members: the service does not check it. Pausing writes stops everybody, those with the Companion too.
- An ordinary method works for the whole organization before anybody checked it. The checks at that moment find secrets, copies and programs that would run, never whether the method is right. Until two colleagues say that it worked, its page says that it is new, and answers to agents carry that as a code; agents are not told to mention it or to ask whether it worked. So fewer methods become proven, and a wrong one may be used a few times before somebody says so. An owner can switch back to approval first.
- Whether a method is ordinary depends on its kind and on what the author's agent says about it. A price or a company rule that was kept as an ordinary method works at once too; the page asks the author not to do that.
- Whoever looks after a price, a fact or a company rule puts it in force alone. A mistake in it reaches everybody at once, until somebody says that it is wrong or it is taken back. That no second person checked it stands on its page and as a code in the answers to agents; colleagues hear it only if they ask. Whether something is a contract or a promise to a customer is up to that person and their agent; the page reminds them.
- Somebody who agreed to say yes in the conversation relies on their agent to report that yes truthfully. One call with the text and that yes keeps it at once. No field can prove that the person was really shown these words; the receipt says them again, with the reason that colleagues read, and whatever else was sent along and the words do not say is asked once more. It counts for keeping a method, asking and answering colleagues, and the prices and rules that they look after, up to a number a day, and can be switched off on “My connections”. It counts for shared tables and long texts too: a new one is one of that number, a changed row is not, so an agent that reports a yes wrongly can change many in a day. Each change stands there with the person's name and can be taken back for 90 days. A wrong price confirmed this way reaches everybody at once, without a second person. A mistake can be put right, but not what colleagues already read or did with it.
- A correction that somebody handed in is shown to colleagues beside the text in force before anybody confirmed it, without a name, as not confirmed yet. Whether to go by it is up to them and their agent. This holds for corrections handed in since this is so, not for earlier ones, never for a contract or a promise, and not where an owner wants approval first.
- That a contribution was accepted, approved or proven is told when the person opens the organization, and not beside other work. A connection that is fixed to one organization opens nothing, so there it stands only in the lists (`list_submissions`) and on the pages. What was returned or turned down is told everywhere.
- The sentence that says why a method was stopped is written by the person who stopped it. Colleagues who could read the method see it, and nobody checks it.
- Shared tables and long texts are there only where the operator has switched them on (`KEEP_DOCUMENTS`). Every member can read all of such a table and change it; where an owner wants approval first, only maintainers and owners keep and change them. There is none for a few people only. Nobody checks whether a changed row is right: the page says who changed it, and for 90 days a change can be taken back. The checks that keep out passwords, pay, bank accounts and home addresses go by headings and by what things look like, so they can miss one. At most 300 rows, 60 columns and 15,000 characters. A file on somebody's computer does not change by itself. When an export is made, they leave as they are at that moment, and whoever kept them is not asked; the owner's yes is enough.
- A fact kept on somebody's own word says so. The service did not look for a source.
- One colleague who says that a method is wrong holds it for everybody until its author or a maintainer looks.
- Members see that somebody independent checked a method, but not who. Maintainers see the name, unless they wrote part of it.
- The record of who has seen what others said about a version is deleted after 365 days, like the record of who read what. If the version is still not approved by then, a check by such a person counts as independent again.
- The general review standard covers only basics, such as whether somebody else can follow the steps. It is weaker than a standard written for the job. A version checked only by it says so.
- The A2A Companion on your computer is trusted as you. Whoever controls that computer or your account there can read what you may read and act as you. If they also control your signed-in browser, they can approve things in your name. If a computer is lost or infected, disconnect its clients on the connections page from another device.
- When the same work is reported as used through two of your connections within an hour, it counts once. That is recognized by its short name, so two different pieces of work with the same name can count once too. Both records are kept.
- What a colleague or their agent has already read, copied or downloaded cannot be taken back. Leaving, revoking or suspending only stops what comes after.
- Nobody in an organization can delete accepted content, with one exception. A version can be stopped, so that it is no longer used, but its text stays. The exception is a shared table or long text: an owner can erase all that stands in it, now and in the record of its changes. Its name, what it was for, and who kept or changed it when stay. After an organization is closed, writing, exports and downloads stop at once, and members can still read. After the period the owner chose nobody can read it any more, and the operator deletes it by hand; the service reminds them every week until it is done. Backups made before run out at most 30 days after they were made. Ask the operator to confirm that it was done.
- Restoring a backup brings back members, grants and licenses that were removed, revoked or expired early since then. Everything is locked and only owners can enter until an owner has checked them and withdrawn again what should stay withdrawn. An owner removed after the backup comes back as an owner too, so the operator has to deal with that first. Questions that were taken back since then return with their text too, and have to be taken back or erased again.
- A question left for the organization shows no name. In a small organization, or from what it says, somebody may still guess who asked, and also when a question disappears just as a person leaves. Taking it back erases its text here at once, but not what a maintainer has already read, and backups keep it until they expire.
- Whoever operates the service can reach the database, and so can see who left a question.
- What you tell the A2A.FUN team is shown to it without your name and organization. So far few organizations use the service, so the team may still guess who wrote it, also from what it says. Whoever operates the service can reach the database, and so can see who wrote it and from where.
- The page on which the team reads this uses a restricted role of the database. A mistake in the page cannot read names, organizations or anything else, and the ordinary part of the service cannot answer for the team. It is no wall inside the service: whoever can run code there, or query with its login, or finds a query that lets them add text to it, can take that role too and read all of it. Without the page they could do so only person by person.
- Whoever takes over a sign-in that the operator named for the team, or holds an unlocked phone that is signed in, can read and answer it. A session lasts 12 hours, like any other. The service does not keep who opened the page, nor which of the team answered.
- That this text reaches no AI service rests on the people of the team keeping to it. The page makes copying and translating harder, but it cannot stop a picture of the screen, a browser that translates by itself or a keyboard that learns.
- "It works now" may have been passed on by an agent, without a person having tried it. Somebody who is in no organization, or cannot connect, cannot write to the team this way, only on [GitHub](https://github.com/oviswang/a2a/issues). The page of the team is in Chinese and English only.
- When a problem was corrected, only old work with a recorded use is listed for another look, for 180 days. Work that was never recorded may be affected too. What somebody writes after looking again is their own word and proves nothing.
- The website and the pages of the service are in 20 languages. Chinese and English were written; the other 18 were translated from them. For the pages of the service, every text on a page where somebody decides something was translated back by a second reader before that reader saw the original, and then compared with it: signing in, connecting, joining, confirming, checking and approving, exporting, licenses, questions and leaving. A text that changes is read back again before its language is released. The reasons given for a refusal are translated but not read back. AI models did both the translating and the reading back. No native speaker has read any of the 18 yet, so a sentence can sound odd or be less exact than it should be. English is one step away on every page that shows again when you open its address.
- The service follows the language of your browser until you choose one there or come from the website by a link that names it. A language chosen only in the menu of the website is not known to the service, because the website sets no cookie. A link to the language menu on somebody else's site opens the page, but is not remembered.
- Changing the language on a page with a form starts the form again: what you had typed or chosen is gone. The page of the sign-in provider is in the language it chooses itself. The text for passing on an invitation exists in the language of whoever invites and in English; an English page offers Chinese instead.
- Days and times on the pages are those of Singapore and Beijing (UTC+8), wherever you are. A time names the zone.
- On Arabic and Urdu pages everything others wrote begins at the right, also text in a language that runs from left to right. The words keep their order.
- The [privacy policy](https://a2a.fun/privacy/) and the [terms](https://a2a.fun/terms/) are in Chinese and English only, and so are the A2A Companion and the commands for whoever runs the service.
- The service answers agents in English. Agents usually answer you in your language. What a member wrote is shown as it was written, in whatever language that is.
- After you connect a client to another organization or with another account, an old conversation still holds what was read there before. The service cannot see or clear that. Open a new conversation.

## What needs the A2A Companion for now

These steps have no page, and a direct connection refuses them. They work in Claude Code or Codex with the [A2A Companion](../adapters/README.md). In brackets is what the service calls them.

- **The organization:** close one that others still belong to (`request_org_closure`; if you are alone in it, you can close it on a page, where any owner can also take a closure back). Pause or resume writes, exports, business connections or the access of everybody but owners, and switch automatic archiving and notices (`set_org_controls`; automatic lookup has its switch on the connections page).
- **Restricted content:** let an agent read it (`get_version`; a person who may read it can open it on its page). Share something that only some members may read, or a method that others may find but not read, and suggest a change to such a thing (`prepare_share`, `propose_change`).
- **Sessions:** choose the organization for each session (`select_org`, `context_status`, `close_context`). Look for something similar before a text is stored (`discover_candidates`).
- **Checks:** settle a disagreement between reviewers (`adjudicate`); a contradiction between two rules is decided on its page, or with a yes in the conversation where the person agreed to that. Record a check of a capability, or one made by a program (`record_review`). Approve a version with a date for its next check, or renew that date (`approve_version`). Report that the answers of a sample became known (`mark_sample_leaked`). Close a problem that was confirmed as critical (`close_issue`). Record how two versions relate (`link_assets`).
- **Capabilities:** put approved methods together and publish them (`create_capability`, `publish_capability_version`, `publish_delivery`).
- **Evaluations:** `verify_environment`, `request_adaptation_eval`, `reserve_eval_run`, `record_eval_run`, `reconcile_eval_cost`, `record_adaptation_decision`.
- **Business systems:** allow a connection, resume it or give it a new key (`create_connector`, `set_connector_state`; pausing and ending one work everywhere). Importing a file is only for programs, over HTTP in such a session (`import_commit`).

# 已知限制

- 请求额度记在单个进程的内存里，只能运行一个实例。
- 存储用量约每小时统计一次，组织可能短暂超出上限。
- 你电脑上的恶意程序可以冒充 A2A Companion（个人端）请求授权。网页会说明后果并由你决定，但不能识别它。
- 有些很少用到的步骤还没有网页，需要 A2A Companion，[下面](#目前只能通过-a2a-companion-做的)全部列出。没有它的所有者，紧急时不能暂停写入或导出；运营方可以停止写入，但会同时停止所有组织的。
- 组织不能要求成员先在自己的电脑上看过全文再发出。只有 A2A Companion 会这样做，而用不用它是成员之间的约定，服务不检查。暂停写入会让所有人都不能写，用 A2A Companion 的人也一样。
- 普通方法在有人检查之前，全组织就能用。留下时的自动检查只找密钥、重复内容和会自动运行的程序，判断不了方法对不对。两位同事说有效之前，它的网页上写着是新方法，给智能体的回答里也有代码标明；智能体不会主动提起，也不会追问好不好用。所以变成“已验证”的方法会少一些，不对的方法，可能要被用过几次才有人指出。所有者可以改回先批准、后使用。
- 一个方法算不算普通，看它的类型，以及作者的智能体怎么说明它。把价格或公司规定当普通方法留下，也会马上生效；网页会提醒作者不要这样做。
- 价格、事实和公司规定，由负责人一个人确认就生效。写错了，会马上影响所有人，直到有人说不对，或者负责人收回。没有第二个人检查过，这一点写在网页上，给智能体的回答里有代码标明；同事问起才会听到。一项内容算不算合同或对客户的承诺，由负责人和负责人的智能体判断，网页会提醒。
- 同意“以后在对话里确认”的人，要靠自己的智能体如实转达那句“好”。带着原文和这句“好”调用一次，就留下了。没有哪个字段能证明本人真的看过这段文字；回执会把它再写一遍，也写上给同事看的理由；一起发来的、文字里没有说到的，会再问一次。它对留下方法、问同事、答复同事，以及自己负责的价格和规定有效，每天有次数上限，随时可以在“我的连接”里关闭。这样确认的价格如果错了，会马上影响所有人，没有第二个人检查。说错了可以改回去，但同事已经读到的、已经照着做的，收不回来。
- 有人交来的更正，在负责人确认之前，就会和现在用的文字一起给同事看到：不写是谁交的，写明还没确认。照不照着做，由同事和他们的智能体判断。只有这样显示以后交来的才会，更早的不会；合同和承诺从不这样显示。
- 交来的内容被接受、批准或验证了，在本人打开组织时告诉他，平时做别的事不会插进来说。固定使用一个组织的连接没有“打开”这一步，所以只在列表（`list_submissions`）和网页里看得到。被退回或没有采纳的，在哪里都会说。
- 共用的表格和长文，要运营方打开了才有（`KEEP_DOCUMENTS`）。每位成员都能看到并修改整份内容，不能只给几个人看。改的那一行对不对，没有人检查：网页上写着是谁改的，90 天内可以退回。拦住密码、工资、银行账号和住址的检查，靠的是表头和内容的样子，可能漏掉。最多 300 行、60 列、15,000 个字。某个人电脑上的文件不会自己跟着变。导出时，它们按那一刻的样子带走，不会再问留下它的人，所有者同意就行。
- 只要有一位同事说方法不对，它就会对所有人暂停，直到作者或维护人看过。
- 成员能看到一个方法有人独立检查过，但看不到是谁。维护人能看到名字，除非自己参与写过。
- 谁看过别人对某个版本的意见，这份记录和阅读记录一样，在 365 天后删除。到那时版本还没有批准的，这个人之后的检查会重新算作独立检查。
- 通用检查标准只看基本要求，例如别人能不能照着做。它不如专为这项工作写的标准严格。只按它检查过的版本会写明这一点。
- 你电脑上的 A2A Companion 被当作你本人。谁控制了这台电脑或你在上面的账号，谁就能读到你能读的内容，并以你的身份操作；如果还控制了你已登录的浏览器，就能替你确认。电脑丢失或中毒时，请在另一台设备上打开“我的连接”页面，断开它的客户端。
- 同一件工作在一小时内通过你的两个连接各登记一次使用时，只算一次。这是按简短的名称判断的，所以两件同名的工作也可能只算一次。两条记录都会保留。
- 同事或他的智能体已经读到、复制或下载的内容无法收回。退出、撤销和停用只对之后有效。
- 组织里没有人能删除已接受的内容，只有一种例外。可以停用一个版本，让它不再被使用，但文字还在。例外的是共用的表格和长文：所有者可以把里面的内容连同改动记录里的内容一起删掉，只留下名字、用途，还有谁在什么时候留过、改过。组织注销后，写入、导出和下载立即停止，成员仍可读取。所有者选定的保留期满后，没有人能再读取，由运营方手动删除；没有删除时，服务每周提醒运营方一次。之前做的备份，每份最多保留 30 天。请要求运营方确认已删除。
- 从备份恢复后，备份之后移除的成员、撤销的授权，以及撤销或提前结束的许可都会重新生效。核对完之前一切锁定，只有所有者能进入；所有者要把该撤的重新撤掉。备份之后才被移除的所有者也会恢复为所有者，须先由运营方处理。备份之后撤回的提问会连同文字一起回来，需要重新撤回或清除。
- 留给组织的提问不显示名字。但组织很小时，或者从内容本身，别人仍可能猜到是谁问的。有人退出或被移除时，其提问同时消失，也可能让人猜到。撤回会立即清除这里的文字，但维护人已经读到的收不回，备份里的要等备份到期。
- 服务的运营方能接触数据库，因此能查到提问是谁留下的。
- 你给 A2A.FUN 团队的反馈，团队看到时不带你的名字和组织。目前使用服务的组织很少，团队仍可能猜到是谁写的，从内容本身也可能猜到。服务的运营方能接触数据库，因此能查到是谁、从哪个组织写的。
- 团队看反馈的网页使用数据库里一个受限的角色。网页出错时，读不到名字、组织和别的内容；服务的其他部分也不能替团队答复。但它不是服务内部的一道墙：谁能在服务里运行代码、能用服务的登录名查询，或找到一处可以插入语句的漏洞，也能换成这个角色，一次读到全部反馈。没有这个网页时，只能一个人一个人地读。
- 谁控制了运营方为团队指定的登录账号，或者拿到已登录又没有锁屏的手机，就能看到并答复这些反馈。登录和其他人的一样，12 小时后失效。服务不记录谁打开过这个网页，也不记录是团队里哪一位答复的。
- 这些文字不交给 AI 服务，要靠团队的人自己遵守。网页让复制和翻译变得不方便，但拦不住截屏、会自动翻译的浏览器和会学习的输入法。
- “现在好了”可能是智能体转告的，不一定有人真的试过。没有加入任何组织或连接不上的人，不能这样写给团队，只能到 [GitHub](https://github.com/oviswang/a2a/issues) 上提出。团队的网页只有中文和英文。
- 问题有了修订以后，只能列出 180 天内登记过使用的旧工作，供本人再看一次。没有登记的也可能受影响。本人看过后写下的结果是本人的说明，不能当作证明。
- 网站和服务的网页有 20 种语言。中文和英文是直接写的，另外 18 种由它们翻译而来。服务网页里，凡是需要本人作决定的页面，上面的文字都由另一位没有看过原文的译者回译核对：登录、连接、加入、确认、检查和批准、导出、许可、提问、退出。文字改动后，要重新核对才能发布这种语言。拒绝时给出的理由有译文，但没有这样核对。这 18 种都还没有母语者读过，所以有的句子可能不自然，或者不够准确。凡是打开网址就能再次看到的网页，都可以一步切换到英文。
- 服务的网页跟随浏览器的语言，直到你在那里选择一种，或者从网站上带着语言的链接过来。只在网站菜单里选的语言，服务并不知道，因为网站不设 Cookie。别人的网站上切换语言的链接只会打开网页，不会记住选择。
- 在有表单的网页上切换语言，表单会重新开始，已经填写或选择的内容会丢失。登录服务商的网页用什么语言，由它自己决定。用来转发邀请的文字，只有邀请人所用的语言和英文两种（英文网页另附中文）。
- 网页上的日期和时间都按北京和新加坡的时间（UTC+8），不管你在哪里。写到时刻的地方会注明时区。
- 在阿拉伯文和乌尔都文的网页上，别人写的内容一律从右边开始，从左往右书写的文字也一样。文字本身的顺序不变。
- [隐私政策](https://a2a.fun/privacy/#zh)和[使用条款](https://a2a.fun/terms/#zh)只有中文和英文，A2A Companion 和运营方使用的命令也是。
- 服务用英文回答智能体，智能体通常会用你的语言回答。成员写的内容按原文显示，不翻译。
- 一个客户端换了组织或账号以后，旧对话里还留着以前读到的内容。服务看不到，也清除不了。请新开一个对话。

## 目前只能通过 A2A Companion 做的

这些步骤还没有网页，直接连接会拒绝。在 Claude Code 或 Codex 里通过 [A2A Companion](../adapters/README.zh-CN.md) 可以完成。括号里是服务对它们的叫法。

- **组织：** 注销还有其他成员的组织（`request_org_closure`；只有你一个人的组织，可以在“退出组织”的页面上注销，那一页也可以取消任何组织的注销）。暂停或恢复写入、导出、业务连接，或只允许所有者进入；开关自动归档和后台通知（`set_org_controls`；自动查找在“我的连接”页面开关）。
- **受限资料：** 让智能体读取（`get_version`；有权看的人自己可以在网页上打开）。分享只给部分成员看的内容，或者别人能找到但看不到步骤的方法，以及修改这样的内容（`prepare_share`、`propose_change`）。
- **会话：** 每次会话单独选择组织（`select_org`、`context_status`、`close_context`）。文字保存之前先查有没有相似的（`discover_candidates`）。
- **检查：** 处理检查人之间的分歧（`adjudicate`）；两条规定互相矛盾，在它的页面上决定；同意过在对话里确认的，在对话里说“好”也行。登记对一项能力的检查，或由程序做的检查（`record_review`）。批准时写明下次复查的日期，或延后这个日期（`approve_version`）。登记样本的答案已经泄露（`mark_sample_leaked`）。关闭已确认为严重的问题（`close_issue`）。登记两个版本之间的关系（`link_assets`）。
- **能力：** 把批准过的方法组成一项能力并发布（`create_capability`、`publish_capability_version`、`publish_delivery`）。
- **评测：** `verify_environment`、`request_adaptation_eval`、`reserve_eval_run`、`record_eval_run`、`reconcile_eval_cost`、`record_adaptation_decision`。
- **业务系统：** 批准一个业务连接，恢复它或更换密钥（`create_connector`、`set_connector_state`；暂停和撤销在哪里都可以）。导入文件只供程序使用，要在这样的会话里通过 HTTP 完成（`import_commit`）。
