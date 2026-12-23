// en.js — English locale for Nebflow

export default {
  // === index.html static text ===
  'html.lang': 'en',
  'card.imageFailed': 'Image could not be loaded',
  'card.imageTicketFailed': 'Could not obtain a file ticket.',
  'card.imageFetchFailed': 'Could not fetch the image.',
  'card.imageEmpty': 'The image is empty or invalid.',
  'card.imageRetry': 'Retry',
  'card.imageProxyStatus': 'Image proxy failed · HTTP {status} ({reason})',
  'card.wideHint': 'Wide content · swipe sideways',
  'card.savedSource': 'Source saved',
  'card.reviseHint': 'Click to show the saved source path; edit it and render it in place again',
  'card.copyPath': 'Copy path',
  'card.copied': 'Copied',
  'nav.newAgent': 'New Agent — add a new conversation agent',
  'nav.settings': 'Settings — configure providers, models, and preferences',
  'sidebar.sessions': 'Sessions',
  'sidebar.newFolder': 'New Folder — create a session group',
  'sidebar.toggle': 'Collapse or expand sidebar — show or hide the session panel',
  'sidebar.edgeToggle': 'Toggle sidebar — expand or collapse',
  'sidebar.settingsTitle': 'Settings',
  'sidebar.folderDelete': 'Delete folder',
  'activity.files': 'Files',
  'activity.userTodo': 'To-dos',
  'activity.messages': 'Messages',
  'activity.contacts': 'Contacts',
  'panel.explorer': 'Explorer',
  'panel.messages': 'Messages',
  // UserTodo (2026-12-23 author ruling batch)
  'usertodo.panelTitle': 'To-dos',
  'usertodo.tabOpen': 'Open',
  'usertodo.tabDone': 'Done',
  'usertodo.tabCancelled': 'Cancelled',
  'usertodo.emptyOpen': 'Nothing here yet — things bots need YOU to do will show up here; or click "New" to add one yourself',
  'usertodo.emptyDone': 'No completed to-dos yet',
  'usertodo.emptyCancelled': 'No cancelled to-dos yet',
  'usertodo.loading': 'Loading…',
  'usertodo.error': 'Failed to load to-dos',
  'usertodo.retry': 'Retry',
  'usertodo.new': 'New',
  'usertodo.newTitlePh': 'What needs doing? (one-line title)',
  'usertodo.newDetailPh': 'Details: why you need to do it and how (optional)',
  'usertodo.due': 'Due',
  'usertodo.overdue': 'Overdue',
  'usertodo.from': 'From',
  'usertodo.created': 'Created',
  'usertodo.session': 'Session',
  'usertodo.taskLabel': 'Task',
  'usertodo.complete': 'Complete',
  'usertodo.cancelItem': 'Cancel to-do',
  'usertodo.reopen': 'Reopen',
  'usertodo.edit': 'Edit',
  'usertodo.save': 'Save',
  'usertodo.cancelEdit': 'Discard',
  'usertodo.checkAria': 'Mark done',
  'usertodo.expandAria': 'Expand or collapse details',
  'usertodo.badgeAria': '{n} open to-dos',
  'usertodo.mutateFailed': 'Action failed, please retry',
  'panel.contacts': 'Contacts & Devices',
  // diff 拆面板批（2026-10-22）：左栏「变更文件」面板（委托 diff 摘要条唤起）。
  'panel.diff': 'Changed Files',
  'panel.diffEmpty': 'No diff open. Click the changes summary on a delegate delivery message.',
  // 二次加载清剿批（2026-10-24）：diff 打开链的装载态 + 失败可见反馈（作者令
  // 「任何取数/渲染路径必须有 loading 态与失败可见反馈，禁止静默无响应」）。
  'panel.diffRendering': 'Rendering diff…',
  'panel.diffOpenFailed': 'Could not open in Canvas — click the row to retry.',
  // 台账 #5496：按需回执 404 的用户可读降级（不暴露旁路/HTTP 等内部实现词）。
  'panel.diffUnavailable': "Diff details aren't available right now",
  'panel.diffUnavailableHint': "File diffs aren't synced across devices yet. If this message was created on this device, run the task again to regenerate it.",
  // #27 Project tab + Flow Map tab (direction adjustment: Canvas tab form, team-panel paradigm)
  'project.workspaceOpen': 'Open',
  'project.workspaceReserved': 'Reserved for merge',
  'project.workspaceRunning': 'Working',
  'project.workspaceIdle': 'Idle',
  'project.workspaceFrozen': 'Needs manual recovery',
  'project.mergePhase.accepted': 'Accepted',
  'project.mergePhase.processing': 'Processing',
  'project.mergePhase.paused': 'Paused',
  'project.mergePhase.checking': 'Checking',
  'project.mergePhase.merging': 'Merging',
  'project.mergePhase.validating': 'Validating',
  'project.mergePhase.awaiting-user': 'Awaiting your decision',
  'project.mergePhase.merged-cleanup-pending': 'Integrated; cleanup pending',
  'project.mergePhase.completed': 'Completed',
  'project.mergePhase.failed': 'Failed',
  'project.mergePhase.cancelled': 'Stopped',
  'project.mergePhase.reserved': 'Reserved for merge',
  'project.workspaceCleaning': 'Cleaning',
  'project.workspaceClosedMerged': 'Integrated and closed',
  'project.workspaceClosedRetained': 'Directory removed; branch retained',
  'project.workspaces': 'Workspaces',
  'project.branchMergeTitle': 'Branches and merges',
  'project.branchMergeAction': 'Merge',
  'project.branchMergeConfirm': 'Merge {branch} into {target}?',
  'project.branchMergeApprovalSent': 'Approval card sent for {target}',
  'project.branchMergeNeedsApproval': 'Protected target: author approval requested',
  'project.branchMergeEmpty': 'No registered branches',
  'project.workspacesLoading': 'Loading workspaces…',
  'project.noWorkspaces': 'No managed workspaces',
  'project.title': 'Projects',
  'project.loading': 'Loading projects…',
  'project.workspace': 'Workspace',
  'project.openWorkspace': 'Open in file browser',
  'project.workspaceOpened': 'File browser switched to {path}',
  'project.openWorkspaceFail': 'Could not open the workspace',
  'project.agentFile': 'AGENTS.md',
  'project.agentFileLabel': 'AGENTS.md',
  'project.agentFileOpen': 'View / edit',
  'project.runningAgents': 'Running agents',
  'project.idle': 'Idle',
  'project.empty': 'No projects yet',
  'project.emptyHint': 'Ask any Bot in chat to create a project for you, or click "+" above to create one.',
  'project.emptyCta': 'Ask a Bot to create one',
  'project.emptyCtaBot': 'Ask {bot} to create one',
  'project.emptyCtaHint': 'Fills the instruction into the current Bot chat input — nothing is sent automatically.',
  'project.emptyCtaNoBotHint': 'Select a Bot conversation first, or click "+" above to create a project.',
  'project.emptyPrefill': 'Create a project for me',
  'project.loadFail': 'Failed to load projects',
  'project.notMounted': 'Not mounted',
  'project.backToProjects': 'Back to projects',
  'project.noNodes': 'No nodes',
  'project.archive': 'Archive',
  'project.archiveTitle': 'Archive "{name}"',
  'project.archiveConfirm': 'Archive "{name}"? It will disappear from the Projects panel. Workspace files are all kept — nothing is deleted or moved.',
  'project.archiveDone': '"{name}" archived — hidden from the Projects panel (files kept)',
  'project.archiveFail': 'Failed to archive "{name}"',
  // Realtime updates + create/archive animations (tabrealtime batch 2026-09-17):
  // new-card marker + the two screen-reader announcements (aria-live status row).
  'project.new': 'New project',
  'project.createdAnnounce': '"{name}" created',
  'project.archivedAnnounce': '"{name}" archived',
  // N2 project-tool batch (2026-10-06): the Project tool's action="unmount" face replaced
  // the panel's manual archive button; the announce mirrors the archived one (aria-live row).
  'project.unmountedAnnounce': '"{name}" unmounted — in-flight work stopped, files kept',
  // unmount-console panel batch 2026-11-02: unload button / remount / the "Unloaded"
  // group (visible destination for unmounted projects; same engine path as the tool).
  'project.unmountBtn': 'Unload',
  // gitviz-mvp batch 2026-11-19: card-header entry to the read-only git visualization
  'project.gitVizOpen': 'Git graph (read-only)',
  'project.unmountTitle': 'Unload "{name}"?',
  'project.unmountInflight': 'In-flight right now: {chains} chain(s), {nodes} node(s), {sessions} session(s) — unloading stops all of them first.',
  'project.unmountConfirm': 'Once confirmed, "{name}" disappears from the Projects list and the agent context and can no longer receive dispatches; every local file is kept (zero deletion). ',
  'project.unmountConfirmGo': 'Unload',
  'project.unmountFail': 'Failed to unload "{name}": {detail}',
  'project.unmountedGroup': 'Unloaded',
  // Author order 2026-11-05 08:26: the group-head explainer line is gone (iron rule 8
  // "self-explaining": duplicate explanation + behaviour teaching — the "Unloaded" title
  // already states the state and the Reload button already states the way out). Key
  // `project.unmountedGroupHint` went orphan with it and is removed entirely.
  'project.unmountedRowTitle': '"{name}" unloaded at {at} (local files kept)',
  'project.remountBtn': 'Reload',
  'project.remounting': 'Reloading…',
  'project.remountFail': 'Failed to reload "{name}": {detail}',
  'project.remountedAnnounce': '"{name}" reloaded',
  // Projects-panel bottom-right "+" button + light dialog (projcreate batch, plan B:
  // submit = prefill the main chat input + focus; zero new endpoints, zero new write
  // face). The description box is the ONLY field — no path/name field: plan B never
  // writes to disk from the front end, so a path field the front end cannot validate
  // would be a fake control; the path is resolved by the Nebula-side ProjectCreate
  // path panel.
  'project.createOpen': 'New project',
  'project.createTitle': 'New project',
  'project.createDescLabel': 'Project description',
  'project.createDescPlaceholder': 'Describe what this project is for — the Agent assigns tasks to the project based on this description.',
  'project.createDescCount': '{n}/500',
  'project.createSubmit': 'Create project',
  'project.createCancel': 'Cancel',
  'project.createDescRequired': 'Enter a project description (the Agent assigns tasks from it)',
  'project.createDescTooLong': 'Description is over 500 characters — please shorten it to 500 or fewer.',
  // C1 ADDITION CANDIDATES (projcreate-redesign batch, author ruling 2026-09-24
  // D2(b)+D4): the workspace slot (picker form) and the new direct-submit failure
  // states. Pending the author's review; the sink freezes the wording.
  'project.createWorkspaceLabel': 'Workspace path',
  'project.createWorkspacePick': 'Choose path…',
  'project.createWorkspaceNone': 'No path selected',
  'project.createWorkspaceRequired': 'Choose a workspace path first.',
  'project.createWorkspacePickFail': 'The folder browser failed to load — please try again.',
  'project.createPending': 'Creating…',
  'project.createFailGeneric': 'Creation failed — please try again.',
  // SUPERSEDED (author ruling 2026-09-24 D2(b)): once direct creation landed,
  // these two keys lost their call sites — `createPrefill` existed to build the
  // "one sentence sent to the agent" payload, and `createInputUnavailable` was
  // the forward path's "chat input not found" state. This batch KEEPS the keys
  // byte-identical and only records call sites = 0 (key-face cleanup is out of
  // this batch's write face).
  'project.createInputUnavailable': 'Chat input not found — the description was not filled in.',
  'project.createPrefill': 'Create a project for me. Project description: {desc}',
  // Submit-success hint: registered but deliberately NOT enabled in this batch (same
  // semantics as the existing empty-state CTA — filling the value + focusing is the
  // feedback; the key stays reserved for a later enablement). No call site by design.
  'project.createPrefilled': 'Description placed in the input — press send to create.',
  // === ui-device-faces batch (2026-10-10): face A — "store on device" + face C — project-card device badge ===
  // Copy aligned with the design doc (/tmp/nebflow-coldstart/general/proto-device-agnostic/
  // 20261010_002900_neblink-stage1-ui-faces-design.md §1/§3).
  'project.deviceLabel': 'Store on device',
  // Flat-device design language (author ruling 2026-10-30 "all devices are equal"):
  // neutral self fallback name (the button/menu show the roster's own device name
  // whenever the roster is reachable; this key is only the not-yet-fetched fallback).
  'project.deviceSelf': 'This device',
  'project.deviceOfflineTag': 'Offline',
  'project.deviceMenuFoot': 'Devices come from the NebLink network; offline devices are not selectable and appear automatically once online.',
  // Remote-selected hint line: stated as a storage relationship, never naming "this
  // Mac" (flat design language; author ruling "only a pointer is recorded").
  'project.createDeviceHintline': 'The project will be stored on {device} and run by it; only a pointer is recorded here — files are fetched on demand.',
  // Self-selected hint line (same slot, same sentence shape, no pointer clause —
  // a factual difference, not a device tier).
  'project.createDeviceHintlineSelf': 'The project will be stored on {device} and run by it.',
  // picker-device-switch batch (2026-10-30): reject a pick whose origin device no
  // longer matches the selected storage device (in-picker device switch).
  'project.createDeviceMismatch': 'The picked path does not belong to the selected storage device (the device was switched inside the picker) — please pick again.',
  'project.createWorkspaceLabelRemote': 'Workspace path (on {device})',
  'project.createWorkspacePickRemote': 'Choose a path on {device}…',
  'project.createRemotePending': 'Creating on {device} (a few seconds)',
  'project.createStep1': 'Verify device',
  'project.createStep2': 'Verify directory',
  'project.createStep3': 'Write scaffold',
  'project.createStep4': 'Register project',
  'project.createErrRetry': 'Retry',
  // Flat design language: neutral action wording (was "Use this Mac").
  'project.createErrSwitchLocal': 'Use this device',
  'project.createErrSwitchDevice': 'Switch device…',
  'project.devBadgeTitle': 'Remote project · device {device} · path {path}',
  'project.devBadgeOfflineTitle': 'Remote project · device {device} (offline) · path {path}',
  // 台账 #920 (2026-10-27): device-storage fallback badge (no origin → no path segment)
  'project.devBadgeDeviceTitle': 'Remote project · device {device}',
  'project.devBadgeDeviceOfflineTitle': 'Remote project · device {device} (offline)',
  // 台账 #920 (2026-10-27): panel-side description write-through (always-rendered row + inline edit)
  'project.descLabel': 'Description',
  'project.descEmpty': 'No description yet',
  'project.descEdit': 'Edit description',
  'project.descPlaceholder': 'One line describing this project (wording feeds task routing)',
  'project.descSave': 'Save',
  'project.descCancel': 'Cancel',
  'project.descSaved': '"{name}" description updated',
  'project.descSaveFail': 'Failed to save description ({detail})',
  'flowmap.fail': 'failed',
  'flowmap.done': 'done',
  'flowmap.st.cancelled': 'cancelled',
  'flowmap.archive.taskLabel': 'Task',
  'flowmap.archive.resultLabel': 'Result',
  'agentFile.hint': 'This file is the project workspace agent instructions (AGENTS.md at the workspace root); edit and save it.',

  // === Friends & messages (A2A) ===
  'contacts.searchPlaceholder': 'Username / Email',
  'contacts.notFound': 'User not found',
  'contacts.addFriend': 'Add',
  'contacts.self': 'This is you',
  'contacts.sendMessage': 'Message',
  'contacts.outgoingPending': 'Waiting for their response',
  'contacts.alreadyRequested': 'Request already sent — waiting for their response',
  'contacts.respondRequest': 'Respond to request',
  'contacts.unblock': 'Unblock',
  'contacts.newFriends': 'New Friends',
  'contacts.noRequests': 'No friend requests',
  'contacts.accept': 'Accept',
  'contacts.decline': 'Decline',
  'contacts.accepted': 'Added',
  'contacts.declined': 'Declined',
  'contacts.sentRequests': 'Sent',
  'contacts.empty': 'No contacts yet — search by Username or email',
  'contacts.verifyMessagePlaceholder': 'Add a message (optional)',
  'contacts.ariaRequests': '{n} friend requests',
  'contacts.menuDelete': 'Delete friend',
  'contacts.menuBlock': 'Block',
  'contacts.menuUnblock': 'Unblock',
  'contacts.menuTrust': 'Trust this friend',
  'contacts.menuUntrust': 'Remove trust',
  'contacts.blocked': 'Blocked',
  // ⑦ friend remark (2026-09-12 batch): single entry = friend-row context menu → inline edit.
  'contacts.menuSetRemark': 'Set remark',
  'contacts.remarkPlaceholder': 'Remark (empty clears)',
  'contacts.remarkHint': 'Enter saves · Esc cancels · empty clears the remark',
  // ── Batch 1 (2026-11-02): friend/group profile with two descriptions ─────
  'profile.open': 'View profile',
  'profile.friendTitle': 'Friend info',
  'profile.groupTitle': 'Group profile',
  'profile.close': 'Close',
  'profile.deleteBot': 'Delete Bot',
  'profile.deleteFriend': 'Delete Friend',
  'profile.save': 'Save',
  'profile.saved': 'Saved',
  'profile.sendMessage': 'Send message',
  'profile.accountLabel': 'Account',
  'profile.friendBadge': 'Friend',
  'profile.groupBadge': 'Group',
  'profile.deviceBadge': 'Device',
  'profile.deviceTitle': 'Device profile',
  'profile.deviceNameLabel': 'Device name',
  'profile.devicePlatformLabel': 'Platform',
  'profile.deviceDescLabel': 'Device description',
  'profile.deviceDescPlaceholder': 'Describe this device (empty clears)',
  'profile.online': 'Online',
  'profile.offline': 'Offline',
  // Three-dot entry batch (2026-11-05): the three new rows.
  'profile.searchMessages': 'Search messages',
  'profile.muteLabel': 'Mute notifications',
  'profile.pinLabel': 'Pin chat',
  'profile.friendRemarkLabel': 'My remark',
  'profile.friendRemarkPlaceholder': 'Remark you gave this friend (empty clears)',
  'profile.friendBioLabel': 'Self-introduction',
  'profile.friendBioPlaceholder': "The friend's self-introduction (empty clears)",
  'profile.groupRemarkLabel': 'My group remark',
  'profile.groupRemarkPlaceholder': 'Remark you gave this group (empty clears)',
  // Group description keys retired with the pf group panel (merge batch 2026-12-20):
  // in-panel description wording is single-sourced from `messages.groupAnnouncement`.
  // Cross-device sync badge, tri-state (profile-sync badge batch 2026-11-06,
  // author order 3(a)): the old hardcoded 「本地缓存·未同步」 chip is replaced by
  // the REAL state from GET /api/profile/sync-status (ProfileSync.status),
  // re-read on open / after save / on the profileDescriptionsChanged frame.
  // Honest-first: no evidence of a successful push ⇒ never claim synced.
  'profile.sync.synced': 'Synced',
  'profile.sync.syncing': 'Pending sync',
  'profile.sync.localOnly': 'Local only',
  'profile.friendNote': 'Your remark stays on this device; upstream sync for self-introductions and group descriptions is not available yet, so those are cached locally. Both fields are included in search.',
  'profile.groupNote': 'Your group remark stays on this device; upstream sync for group descriptions is not available yet, so it is cached locally. Both fields are included in search.',
  'contacts.deleteTitle': 'Delete friend',
  'contacts.deleteConfirm': 'This removes {name} from your friends. Chat history is kept.',
  'contacts.blockTitle': 'Block',
  'contacts.blockConfirm': 'You will no longer receive messages or friend requests from {name}.',
  'messages.empty': 'No conversations',
  // Conversation-list **fetch failure** face (empty-state-must-not-lie batch,
  // 2026-11-05). 🔴 Distinct fact from the empty key above, never interchangeable:
  // `messages.empty` renders only when the server ANSWERED that there are no
  // conversations (200 + `[]`); any failed fetch (non-2xx / timeout / parse
  // error) renders this key with a retry control. Self-explaining rule 8: the
  // fact only — the retry control carries the next step.
  'messages.listLoadFailed': "Couldn't load conversations",
  'messages.retry': 'Retry',
  // #5156 console-switch loading state (old console cleared, waiting for target device).
  'console.switching': 'Switching to the target console…',
  'console.switchSlow': 'The target console is not responding — make sure the device is online',
  'console.switchRetry': 'Retry connection',
  // Local-first conversation list (batch 2026-12-14), distinct from both keys
  // above: rows ARE shown, only the sync state is reported. No implementation
  // words (snapshot / upstream) in user-facing copy.
  'messages.syncOffline': "Can't reach the server — showing local history",
  'messages.syncStale': 'Last synced {when}',
  'messages.archive': 'Archive',
  'messages.archivedSessions': 'Archived Sessions',
  'messages.archivedEmpty': 'No archived sessions',
  'messages.restore': 'Restore',
  'messages.delete': 'Delete',
  'messages.back': 'Back',
  'messages.openArchive': 'Archived Sessions',
  // #5140: archive panel's "Recently deleted" section (7-day TTL).
  'messages.trashTitle': 'Recently Deleted',
  'messages.trashEmpty': 'No deleted conversations',
  'messages.trashRemainingDays': '{n} days left',
  'messages.trashRemainingHours': '{n} hours left',
  'messages.trashExpiring': 'Deleting soon',
  'messages.trashDeleteBotTitle': 'Delete chat history for {label}?',
  'messages.trashDeleteBotDesc': 'Moves to Recently Deleted; restorable for 7 days. The bot itself is unchanged.',
  'messages.trashDeleteTempTitle': 'Delete conversation {label}?',
  'messages.trashDeleteTempDesc': 'Moves to Recently Deleted; restorable for 7 days, then permanently deleted.',
  // 🔴 `systemNowFriends` belongs to the **friend-acceptance** context (its only
  // legal consumer = the `friend_accepted` branch of `onFriendEvent` in
  // messages.js) ⇒ the two group keys below are the **key split** product
  // (author 2026-09-16: "the join-group prompt still says you are now friends —
  // wrong": `summaryOf` was kind-blind and put the friend copy on group rows).
  // Both keys land together with zh (no dead keys); consumer = messages.js
  // `groupSummaryEmpty` — the event leg comes first (`groupEventText`, below), and
  // these two are the fallback states (group name present / absent).
  'messages.systemNowFriends': 'You are now friends',
  'messages.groupNoMessagesNamed': 'Group chat “{name}” — no messages yet',
  'messages.groupNoMessages': 'No messages in this group chat',
  // Group-event member names (author ruling 2026-09-16: "{member name} joined the
  // group chat" must carry the name): consumer = `groupEventText` in messages.js
  // (group row empty summary), data source = the additive group-row key
  // `latestEvent` (canon §2.4; six-kind closed set). 🔴 The display name has ONE
  // source = the server's `display_name` (`{name}` = `subject.name`, `{actor}` =
  // the inviter's `actor.name`); no name guessing. zh + en land in one batch
  // (a missing key falls back to the key name itself — see i18n.js) ⇒ never one side only.
  'messages.groupEventCreated': '{name} created the group chat',
  'messages.groupEventJoined': '{name} joined the group chat',
  'messages.groupEventInvited': '{actor} invited {name}',
  'messages.groupEventLeft': '{name} left the group chat',
  'messages.groupEventRemoved': '{name} was removed from the group chat',
  'messages.groupEventRoleGranted': '{name} is now a group admin',
  'messages.groupEventRoleRevoked': '{name} is no longer a group admin',
  // ── Group Bots · batch 3 frontend (2026-12-14, task #4779; consumers = messages.js /
  // friendGroups.js / chat/groupAskCard.js) ─────────────────────────────────
  'messages.groupBotAuthorOwner': "{name}'s Bot",
  // Author-slot badge (author ruling 2026-12-14 14:04: "Bot"). Dedicated key = only
  // this badge; mentionKindLabel('bot') stays untouched for @-mention surfaces.
  'messages.groupBotBadge': 'Bot',
  'messages.groupBotsTitle': 'Group Bots',
  'messages.groupBotCreator': 'Created by {name}',
  'messages.groupBotHostOnline': 'Host device online',
  'messages.groupBotHostOffline': 'Host device offline',
  'messages.groupBotPending': 'Pending approval',
  'messages.groupBotApproved': 'Approved',
  'messages.groupBotApprove': 'Approve',
  'messages.groupBotApproveDone': 'Bot approved',
  'messages.groupBotRemove': 'Remove',
  'messages.confirmGroupBotRemove': 'After removal, "{name}" will no longer read messages in this group. Remove?',
  'messages.groupBotRemovedDone': 'Bot removed',
  // Group settings panel (task #4810 phase 2, 2026-12-18): add-Bot entry / picker / apply / reject.
  'messages.groupBotAdd': 'Add Bot',
  'messages.groupBotEmpty': 'No Bots in this group yet',
  'messages.groupBotNoOwnBots': 'No Bots available under your account',
  'messages.groupBotDisplayName': 'Display name in group',
  'messages.groupBotDisplayNamePlaceholder': 'Enter the name this Bot shows in the group',
  'messages.groupBotApply': 'Request to join',
  'messages.groupBotApplyDone': 'Request sent — waiting for owner or admin approval',
  'messages.groupBotAutoApproveDone': 'Bot added and approved',
  'messages.groupBotServerNotReady': 'Service not ready yet — try again later',
  'messages.groupBotNameTaken': 'That name is already used by another Bot in this group',
  'messages.groupBotAlreadyIn': 'This Bot is already in the group or has a pending request',
  'messages.groupBotNameRequired': 'Enter a display name',
  'messages.groupBotReject': 'Reject',
  'messages.groupEventBotJoined': "{owner}'s Bot \"{name}\" joined the group chat and can read its messages",
  'messages.groupEventBotJoinedNoActor': 'Bot "{name}" joined the group chat and can read its messages',
  'messages.groupEventBotRemoved': 'Bot "{name}" was removed from the group chat',
  'messages.groupAskSubmit': 'Submit',
  'messages.groupAskFreeInput': 'Type your answer…',
  'messages.groupAskAnswerJoin': ', ',
  'messages.groupAskConflict': 'Someone already answered this question first',
  'messages.groupAskConflictBy': 'Answered first by {name}',
  'messages.groupAskEarlySend': 'Send now',
  'messages.groupAskEarlySendFailed': 'Could not send early — please retry',
  'messages.groupAskClosedSent': 'Sent',
  'messages.groupAskClosedExpired': 'Expired',
  // ── group bot batch 2 (ledger #5768, 2026-12-22) — new keys ───────────────
  'messages.groupJumpBotSession': 'Open bot session',
  'messages.groupCardUntitled': 'Untitled card',
  'messages.groupCardLoadFailed': 'Could not load card content',
  'messages.forwardToAgent': 'Forward to agent',
  'messages.forwarded': 'Forwarded to agent',
  'messages.forwardToast': 'Added to input — add a note and send',
  'messages.forwardNoSession': 'Open a chat session in the main window first, then forward',
  // ── msgmenu phase 1 (client, author 2026-09-18 four rulings) — new keys ────
  // 🔴 This batch hard-forbids delete/recall ⇒ **no** `messages.delete*` /
  //    `messages.recall*` keys may be added here (zh-CN.js carries the same note).
  'messages.quote': 'Quote',
  'messages.quoteUnavailable': 'Original message unavailable',
  'messages.quotePlaceholder': 'Original message',
  // quotejump batch (jump = "must be jumpable"): accessible name for the quote
  // block's button semantics (carries the quoted summary text).
  'messages.quoteJumpAria': 'Jump to quoted message: {text}',
  // ── quote-message phase 1 (main-chat right-click quote, spec §6 list): 9 new keys ──
  'chat.quoteJumpHint': 'Jump to quoted message',
  'chat.quoteDeleted': 'Original message deleted',
  'chat.quoteSenderMe': 'Me',
  'chat.quoteTypeImage': '[Image]',
  // Stack-card per-image quote batch (2026-11-02): position label on a quote chip.
  'chat.quoteImagePos': 'Image {n}/{total}',
  'chat.quoteTypeFile': '[File]',
  'chat.quoteTypeTool': '[Tool]',
  'chat.quoteTypeAsk': '[Q&A]',
  // ── multi-quote batch (2026-11-22 author order: quote several messages at once) ──
  // Same-message action name while the target is already quoted (click again = remove).
  'messages.unquote': 'Unquote',
  // Short names on the compact quote chips (auto-shrunk icon chips when ≥2 selected).
  // Fixed-length words by source role — never CSS ellipsis truncation.
  'chat.quoteShortAgent': 'Agent',
  'chat.quoteShortTool': 'Tool',
  'chat.quoteShortAsk': 'Q&A',
  'chat.quoteShortImage': 'Image',
  'chat.quoteShortFile': 'File',
  // Accessible name of a compact quote chip: order number + short name.
  'chat.quoteCompactAria': 'Quote {n}: {name}',
  'chat.quoteCompactOpenAria': 'View original message: {name}',
  'chat.quoteCompactHint': 'Click to view the original message',
  // composer-quote-attachment-unify batch (author order 2026-12-12): accessible name of the
  // attachment group a quote carries (per-item names stay in title/aria-label).
  'att.quoteAtts': 'Attachments in this quote',
  // Quote cap (MAX_PENDING_QUOTES) reached.
  // ── msgchip batch (msg-token short-name quote, author order 2026-11-01): new keys ──
  'chat.msgTokenChipHint': 'View original message',
  'chat.msgTokenUnresolved': 'Unresolved quote',
  'chat.msgTokenPopTitle': 'Original message',
  'chat.msgTokenUnreachable': 'Original message unavailable',
  'chat.msgTokenLoading': 'Loading…',
  'chat.msgTokenExpand': 'Expand',
  'chat.msgTokenCollapse': 'Collapse',
  // ── msgchip-provenance batch (2026-11-01 author order: strip channel prefix): attach note ──
  'chat.msgTokenAttachNote': '{n} attachment(s)',
  // ── delegate-ref-card batch (2026-12-05): delegate reference chip + card ──
  // Status strings map 1:1 onto engine wire values; the frontend only localizes.
  'chat.delegateRefHint': 'View this delegate run',
  'chat.delegateRefCardTitle': 'Delegate details',
  'chat.delegateRefLoading': 'Loading…',
  'chat.delegateRefUnresolved': 'Unresolved quote',
  'chat.delegateRefMissRecordGone': 'This delegate record no longer exists (cleaned up or never dispatched)',
  'chat.delegateRefMissUnreachable': 'Delegate temporarily unreachable (engine offline, tap again)',
  'chat.delegateRefStatusRunning': 'Running',
  'chat.delegateRefStatusInterrupted': 'Interrupted (no live actor in this instance)',
  'chat.delegateRefStatusRestarting': 'Restarting',
  'chat.delegateRefStatusCompleted': 'Completed',
  'chat.delegateRefStatusCompletedNotes': 'Completed ({n} notes)',
  'chat.delegateRefStatusPartial': 'Partially completed',
  'chat.delegateRefGitClosureNote': 'Git closure: not performed by the external executor; if the parent session commits on its behalf, the completion report states the submitting channel (who / when / which commit)',
  'chat.delegateRefStatusFailed': 'Failed',
  'chat.delegateRefStatusCancelled': 'Cancelled',
  'chat.delegateRefStatusReadyMerge': 'Ready to merge',
  'chat.delegateRefStatusStandby': 'Standing by',
  'chat.delegateRefStatusBlocked': 'Blocked',
  'chat.delegateRefStatusUnknown': 'Unknown (task row cleaned up)',
  'chat.delegateRefBrief': 'Task (verbatim brief)',
  'chat.delegateRefBriefCleared': 'Task row cleaned up — the brief is gone, only the record and status remain',
  'chat.delegateRefArchived': 'Record archived (history window; status is the archived terminal reading)',
  'chat.delegateRefExpand': 'Show all',
  'chat.delegateRefCollapse': 'Collapse',
  'chat.delegateRefExecutor': 'Executor',
  'chat.delegateRefProject': 'Project',
  'chat.delegateRefTaskNo': 'Task',
  'chat.delegateRefStarted': 'Started',
  'chat.delegateRefFinished': 'Finished',
  'chat.delegateRefContinuation': 'Continue at',
  'chat.delegateRefLastResult': 'Latest result',
  'chat.delegateRefFailReason': 'Failure reason',
  // Slice 2: model-written card digest states (generating / degraded / disabled).
  'chat.delegateRefDigestLabel': 'Card summary',
  'chat.delegateRefDigestPending': 'Writing the card summary…',
  'chat.delegateRefDigestFailed': 'Summary generation failed — degraded to the brief first line + executor',
  'chat.delegateRefDigestOff': 'Summary generation is off — the small model was not called',
  'messages.multiSelect': 'Multi-select',
  'messages.selectedCount': '{n} selected',
  'messages.selectItem': 'Select message',
  'messages.forward': 'Forward',
  'messages.selectExit': 'Exit',
  'messages.explain': 'Explain',
  // ── forward-generalize batch 1 (author 2026-12-12 ruling 3): D7 forward window retired ──
  // The 16 keys that only the D7 panel used are gone with it (forward one by one /
  // merge forward / forward to / direct / group / note placeholder / no pick / send /
  // cancel / remove chip / no target / nothing selected / forwarded N / skipped /
  // partial). No dead keys; the original wording lives in Git history. Every live
  // forwarding string now lives under `forwardPicker.*`. Same hard ban stands:
  // no delete/recall keys anywhere.
  'messages.copied': 'Copied',
  'messages.copyFailed': 'Copy failed',
  // B+C 批 · 方案 B（不可恢复标记的**文案**半边）：{n} = 无法恢复的附件数。
  // 说清**为什么**（页面刷新把载荷剥离了——localStorage 放不下）与**怎么办**
  // （重新添加）。修前该情形只有 console.warn，对用户是**静默消失**。
  'messages.queueAttachUnrecoverable': '{n} attachment(s) could not be restored because the page was refreshed — please add them again',
  'input.historyAttachLost': '{n} attachment(s) from this history entry are no longer stored on this device — please add them again',
  // attach-split batch (2026-10-24 incident fix): user-visible copy for the server's
  // loud rejection receipt (messageTooLarge) — {size}/{limit} = measured frame MB / server cap MB.
  'send.messageTooLarge': 'This message (~{size} MB) exceeds the {limit} MB delivery limit and was NOT sent — remove some attachments and retry',
  'send.uploadFailedRetry': 'Some files failed to upload — retry or remove failed files before sending',
  'messages.trusted': 'Trusted',
  'messages.trustedHint': 'Trust is on: new messages are auto-forwarded to your agent',
  'messages.loading': 'Loading…',
  // ⑩ message-flow status row (the area is never blank): a cold-path empty
  // response shows the empty state (not an endless spinner).
  'messages.noMessages': 'No messages',
  // Cold-path fetch FAILURE shows the error state (empty-state-must-not-lie family rule:
  // a failure must never be disguised as an empty state).
  'messages.flowLoadFailed': 'Failed to load messages — reopen the conversation to retry',
  'messages.attachUnsupported': 'No attachment entry point in the friend window yet (attachments can be received and downloaded)',
  // attachcl batch (2026-09-16): SEND-face upload-card strings (same family as the
  // receive-face `attach*` keys above but deliberately NOT shared — "uploading, not
  // downloadable yet" (inbound) and "my upload progress" are different facts).
  // `{pct}` is derived from real chunk confirmations only (no fake progress);
  // failure/cancel strings always say "not sent" (fail-closed and visible).
  'messages.attachProgress': 'Uploading {pct}%',
  // 2026-12-16 upload-stuck-at-99% batch: in-ring label for the stage where all bytes
  // are sent and the client is waiting for server confirmation / commit.
  'messages.attachFinalizing': 'Saving',
  // 🔴 `messages.attachSending` (the percentage-free "sending" state added by the imgmsg
  //    batch) was REMOVED by the sendstate batch: its only consumer was the quiet upload
  //    card's sending banner, and that banner is gone entirely (see zh-CN.js note).
  'messages.attachSent': 'Sent',
  'messages.attachFailed': 'Upload failed — not sent',
  'messages.attachCancel': 'Cancel',
  'messages.attachCancelled': 'Cancelled — not sent',
  'messages.attachCancelledRest': 'Cancelled — not uploaded',
  'messages.attachNotSentRest': 'Not uploaded (an earlier file failed)',
  'messages.attachSendFailed': 'Upload finished but the message could not be sent — please retry',
  'messages.attachNoFiles': 'No file to send',
  'messages.attachEmptyFile': '{name} is an empty file (0 bytes) — not sent',
  'messages.attachDownload': 'Download',
  'messages.attachUnavailable': 'Download unavailable: no file source',
  'messages.groupDownloadUnavailable': 'Group download unavailable: some files have no source',
  'messages.attachExpired': 'Attachment expired',
  'messages.attachUploading': 'Uploading — not downloadable yet',
  'messages.attachUnreadable': 'Attachment state unreadable — not downloadable',
  'messages.attachUnnamed': 'Unnamed attachment',
  // Mobile download landing notice (mobile-download batch 2026-11-18). Rendered
  // through the existing notification stack (window.__showToast) — no new style.
  'download.sharedToAlbum': 'Share sheet opened · choose “Save Image/Video” to add it to Photos',
  'download.sharedToFolder': 'Share sheet opened · choose “Save to Files” to pick a location',
  'download.landedIosFiles': 'Downloaded · stored in Files app › Downloads on iPhone',
  'download.landedBrowserDir': 'Downloaded to the browser download folder',
  // Attachment preview (author ruling 2026-09-15): accessible name for the
  // clickable card + the two *visible* degradation messages.
  'messages.attachPreview': 'Preview',
  'messages.attachPreviewUnsupported': 'Preview not supported for this type: {name}',
  'messages.attachPreviewFailed': 'Preview failed — try again',
  'messages.agentBadge': 'Sent by agent',
  // friendgroups phase-1 client leg. 🔴 The agent badge text is CONVERGED to a
  // single value (author ruling 2026-09-16, F1: one generic badge site-wide):
  // `agentBadge` ('Sent by agent') and `agentGroupBadge` ('Sent by Agent')
  // coexisted with different capitalisation ⇒ the latter is deleted (direct
  // chat / friends / group / list-summary prefix all read `messages.agentBadge`;
  // no dead keys).
  'messages.draftTag': '[Draft]',
  'messages.groupUntitled': 'Group chat',
  'messages.memberCount': '{n} members',
  // Group panel merge (2026-12-20, plan ①): hero sub "N members · M bots" (M = active
  // roster bots; roster unavailable ⇒ fall back to plain member count above).
  'messages.memberCountWithBots': '{n} members · {m} bots',
  // FIX-1 / S3 (group @ optimization 2026-12-20): panel hint, dropdown and miss card.
  'messages.groupMentionHint': 'Type @ in the composer to mention a Bot',
  'messages.groupMentionTitle': 'Members & bots you can @',
  'messages.pendingServer': 'Awaiting server',
  'messages.groupBotPendingCount': '{n} pending',
  // S3 miss explanation card (right-aligned local card, appended after the send
  // confirms; presentation-only, never persisted).
  'messages.groupMentionMiss': 'No group Bot named "{name}"',
  'messages.groupMentionMissNote': 'Message sent, but no Bot was triggered',
  'messages.groupMentionMissPrefix': 'Bots you can @ here: ',
  // Plan A (2026-12-20 added scope · GBP-REQ-006 "original chat read-only" rule):
  // the read-only jump bar + flow system card for the bot's own 1:1 chat.
  'messages.botGroupStandingBy': '{bot} stands by in "{group}"',
  'messages.botGroupReadonlyHint': 'This chat is read-only · tap to go to the group and @ it',
  // Merge batch 2026-12-20: dead key `messages.groupSettings` deleted — the group
  'messages.groupChatName': 'Group chat name',
  'messages.groupAnnouncement': 'Announcement',
  'messages.groupAnnouncementPlaceholder': 'Write an announcement (up to 64 characters)',
  'messages.groupRenamed': 'Group name updated',
  'messages.groupMembers': 'Members',
  'messages.roleOwner': 'Owner',
  'messages.roleAdmin': 'Admin',
  'messages.roleMember': 'Member',
  // "Add members" entry (ruling C/D/G/H): the label names the action itself
  // (the old "Invite friends" named the candidate source instead ⇒ key deleted).
  'messages.groupAddMember': 'Add members',
  'messages.groupInviteSend': 'Send invites',
  'messages.groupInvitedPending': 'Invite sent — waiting for their confirmation',
  'messages.groupInviteFailed': '{n} invite(s) failed to send',
  // Set / revoke admin (ruling ①: owner-only; canon §B.2 idempotent route)
  'messages.groupSetAdmin': 'Make admin',
  'messages.groupRevokeAdmin': 'Revoke admin',
  'messages.groupAdminSet': 'Now an admin',
  'messages.groupAdminUnset': 'Admin revoked',
  'messages.groupKick': 'Remove',
  'messages.groupKickedDone': 'Removed from group',
  // "You were removed" event copy (consumer = the `not_member` branch of
  // `groupErrToast` in friendGroups.js:73). As of 2026-09-16 the key was MISSING
  // on both sides ⇒ that toast rendered the raw key name `messages.groupKicked`
  // (missing-key fallback returns the key itself, i18n.js:28). Filled in with the
  // same family, zh + en in one batch (no single-language additions).
  'messages.groupKicked': 'You were removed from the group',
  // Removal confirmation now carries the CONSEQUENCE clause (ruling D: match the
  // leave / dissolve wording — removal was the only destructive action without it).
  'messages.confirmKick': 'Remove {name} from the group? They will stop receiving this group\u2019s messages, its history will no longer be visible to them, and they must be invited again to rejoin.',
  'messages.groupLeave': 'Leave group',
  'messages.confirmLeave': 'After leaving you will stop receiving this group\u2019s messages, and its history will no longer be visible.',
  'messages.groupLeft': 'You left the group — its history is no longer visible',
  'messages.groupDissolve': 'Dissolve group',
  'messages.confirmDissolve': 'Dissolving disables the group for every member. This cannot be undone.',
  'messages.groupDisbanded': 'The group has been dissolved',
  'messages.groupCreated': 'Group created',
  'messages.groupNotFound': 'This group does not exist or has been dissolved',
  // Owner-cannot-leave hint (ruling K / plan §9 D1: this key was MISSING, the
  // screen printed the raw key name; call site = the owner branch of the drawer).
  'messages.groupOwnerNoLeave': 'The owner cannot leave the group — the group can only be dissolved.',
  // Group-domain error states (canon §B.4): the privilege code must be VISIBLE
  // and must stay distinguishable from an auth failure.
  'messages.groupNotAdmin': 'You do not have permission to do that (owner or admin only).',
  'messages.groupMemberNotFound': 'That person is no longer in this group',
  'messages.groupRoleInvalid': 'Invalid role value',
  'messages.groupsUnavailable': 'Group chat is unavailable',
  'messages.notFriendBlocked': 'You can no longer message this contact',
  'messages.loginRequired': 'Log in to your {lowerBrand} account to use messages and contacts',
  // Expired ≠ never-logged-in (2026-12-06 report batch): both used to share the
  // sentence above, telling the user "you are not logged in" when the truth was
  // "your session was judged dead".
  'messages.sessionExpired': 'Your session has expired — the conversation list stopped refreshing',
  // Login-arch batch A (2026-12-02, author order): the console carries NO login UI —
  // sign-in always jumps to the website account page. The whole `login.*` family
  // (login card / three-part failure copy, 64 keys) was removed with the card,
  // together with 7 orphaned keys (messages.login / contacts.relogin / plugins.relogin
  // / settings.switchAccount / neblink.cleanupRelogin / social.scan.authExpired /
  // externalOpen.err.credentialRequired), symmetrically in zh/en, zero code
  // references (grep-verified). The backend CredentialFailure copy mirror is now
  // carried by CLI/gateway (wire error strings); `CredentialDiagnosticsSpec`'s R4
  // assertions were flipped accordingly.
  'messages.reconnecting': 'Connection lost, reconnecting…',
  'messages.networkError': 'Network error — please check your connection',
  'messages.inputPlaceholder': 'Type a message',
  'messages.voiceInput': 'Voice input',
  'messages.send': 'Send',
  // rcptcode batch (2026-09-20): friend-leg TERMINAL copy (consumers = the
  // `FRIEND_TERMINAL_TEXT` whitelist and the `sendFailedCode` unknown-code fallback
  // in messages.js). The code set lives in friendsApi.js `FRIEND_TERMINAL_CODES`.
  // zh + en in one batch (no single-language additions).
  'messages.friendNotFriends': 'You are no longer friends — the message was not sent',
  'messages.friendNotBlocker': 'You have not blocked this user, so that action is not available',
  'messages.friendReplyTargetInvalid': 'The quoted message is no longer available — the message was not sent',
  'messages.sendFailedCode': 'Send failed ({code})',
  'messages.yesterday': 'Yesterday',
  'messages.ariaUnread': '{n} unread messages',
  'messages.copy': 'Copy',
  // fm-md-social batch (2026-11-02): markdown external links in friend/group/device
  // messages need a second confirmation — the body comes from a peer, not from us.
  'messages.mdLinkTitle': 'Open external link',
  'messages.mdLinkConfirm': 'This message came from outside. The link points to {host}. Open it in a new window?',
  'messages.mdLinkOpen': 'Open',
  'contacts.searching': 'Searching…',
  'contacts.notFoundHint': 'The user may not have set a Username yet, or the input may be wrong',
  'contacts.cancelVerify': 'Cancel',
  'contacts.alreadyFriends': 'Already friends',
  'contacts.searchError': 'Search failed, please try again',
  'contacts.searchAuthError': 'Session expired — please log in again',
  'contacts.neblinkOff': 'Device Interconnect is not enabled — friend features unavailable',
  'contacts.listError': 'Friend list failed to load',
  'contacts.requestsError': 'Friend requests failed to load',
  'contacts.retry': 'Retry',
  // friendgroups phase-1 client leg: create-group / group invites
  // (contract = main card case-1 interface list + A-4).
  'contacts.createGroup': 'New Group',
  'contacts.createGroupTitle': 'Start a group chat',
  // Unified-panel batch (2026-11-06): label for the top-left back round button.
  // Panel-header single-source batch (2026-11-30): shared factory back label.
  'nav.back': 'Back',
  'contacts.createGroupName': 'Group name',
  // Create-group panel skeleton, 4 sections (2026-09-16 visual rework): input
  // placeholder example / list section label / empty-state guidance. Landed in
  // the same batch as zh-CN (no dead keys).
  'contacts.createGroupNameHint': 'e.g. Project team',
  'contacts.createGroupMembers': 'Select members',
  'contacts.createGroupEmpty': 'No friends to invite yet — add friends under “New Friends” first',
  'contacts.createGroupNameRequired': 'Group name is required',
  'contacts.createGroupSelected': '{n} selected',
  'contacts.createGroupCap': 'Groups are limited to 50 members',
  'contacts.createGroupSubmit': 'Create',
  'contacts.groupInvites': 'Group invites',
  'contacts.groupInviteFrom': '{name} invited you to join',
  'header.bgTasks': 'Background tasks',
  'input.placeholder': 'Type a message...',
  'input.ph.attachments': 'Files attached — type a message to send together',
  'input.ph.listening': 'Listening…',
  'input.ph.drag': 'Press the voice orb and swipe right for full-duplex voice',
  'input.skillPlaceholder': 'Provide input for skill...',
  'input.compactPlaceholder': 'Optional compaction instruction — press Enter to compact...',
  'input.voiceListening': 'Listening...',
  'input.voiceBtn': 'Voice input',
  'voiceMode.hint': 'Just speak — messages send themselves, replies play aloud. Esc to exit.',
  'voiceMode.thinking': 'Thinking…',
  'voiceMode.speaking': 'Speaking',
  'voiceMode.interrupted': 'Interrupted',
  'voiceMode.error': 'Voice unavailable. Check microphone permission or connection, then exit and try again.',
  'voiceMode.sendFailed': 'Message not sent — connection is offline',
  'input.voiceHint': 'Release to send',
  'input.queued': 'Queued',
  'input.sendImmediate': 'Send Now',
  // Conversation-liveness batch (2026-10-22): instant ack mark for busy-queued
  // interjections + disconnect banner texts.
  'ws.connBanner.reconnecting': 'Connection lost · reconnecting…',
  'ws.connBanner.pending': 'Connection lost · reconnecting… {n} message(s) waiting to send',
  'ws.connBanner.offline': 'Offline · viewing cached content',
  'ws.connBanner.offlinePending': 'Offline · {n} message(s) will send when online',
  'sw.indexUpdatedPending': 'A new console version is available — refresh when your current task finishes',
  // Console single-instance batch (2026-10-27): takeover modal (takeoverModal.js);
  // four-fix batch (2026-10-29 author ruling): exit-face/re-enter retired (exit now
  // navigates to the website profile); retake loading + failure hint added.
  // Retake-must-land batch (2026-11-01 author ruling ①): retake rides the HTTP leg
  // (verdict rides the response itself — no dependency on this page's ws), and
  // failures surface a classified reason on the card + toast (never silent).
  'takeover.title': 'Console opened elsewhere',
  'takeover.msg': 'You signed in to the console somewhere else. This window has yielded control — exit, or retake it.',
  // Seat-misjudgement batch (2026-12-06, author report): the takeover card MUST distinguish
  // "another device really took over" from "the seat was let go during an interrupted
  // connection" — two different events to the user, never one shared sentence.
  'takeover.msgOther': 'Another device ({device}) took over the console at {time}. This window has yielded control — exit, or retake it.',
  'takeover.msgOtherPlain': 'Another device took over the console at {time}. This window has yielded control — exit, or retake it.',
  'takeover.msgInterrupted': 'This window let go of the seat while the connection was interrupted (no other device took over). Press Retake Control to continue.',
  'takeover.deviceMobile': 'phone',
  'takeover.deviceDesktop': 'computer',
  'takeover.retake': 'Retake Control',
  'takeover.exit': 'Exit',
  'takeover.retaking': 'Retaking…',
  'takeover.retakeFailed': 'Retake failed — please try again',
  'takeover.errNetwork': 'Cannot reach the host — check the network and retry',
  'takeover.errTimeout': 'Host not responding (timeout) — retry shortly',
  'takeover.errAuth': 'Session expired — sign in again, then retry',
  'takeover.errDisabled': 'Single-instance switch is off — this window needs no retake',
  'takeover.errRefused': 'The host refused this retake',
  // Dead-seat batch (2026-12-03): an unidentifiable joiner gets consoleRecovery ⇒ a
  // visible way out; silent zero frames are not allowed.
  'takeover.recoveryTitle': 'This page is not receiving content yet',
  // Seat self-heal batch (2026-12-05): when identity is unprovable the page must NOT
  // blame "another window" — that window is usually this page's own previous hop.
  'takeover.recoveryMsg': 'The previous window still holds the seat; it is being reclaimed. If this page stays stuck, tap Refresh to continue.',
  // Only used when the server's `other` flag is true (both identities present and different).
  'takeover.recoveryMsgOther': 'Another open window still holds the seat. Tap Refresh to continue, or close that window.',
  // One action per button: cache upgrade is a side effect of refreshing, not a parallel command.
  'takeover.recoveryRefresh': 'Refresh',
  'takeover.recoveryRefreshing': 'Refreshing…',
  // BU watch-entry batch · branch 4 (2026-12-02, design §5): structured takeover
  // request card — button uses the author's verbatim phrase; copy assertions key
  // on i18n, never hardcoded strings.
  'takeover.openInCanvas': 'Open in Canvas',
  'takeover.openBtn': 'Open Canvas Takeover',
  'takeover.pan': 'Pan view',
  'takeover.keyboard': 'Keyboard',
  'takeover.hideKeyboard': 'Hide keyboard',
  'takeover.requestFrom': 'AskHost takeover',
  'takeover.pending': 'Waiting for takeover',
  'takeover.timedOut': 'This request timed out; the agent has resumed',
  'takeover.handbackBtn': 'Hand back control',
  'takeover.bannerHuman': 'Human control active · Agent writes locked',
  'takeover.bannerDisconnected': 'Last frame (stale) · Input revoked',
  'takeover.bannerPausedTag': 'Agent paused',
  'takeover.disconnectTitle': 'Connection lost or target state unconfirmed',
  'takeover.disconnectDesc': 'Agent stays paused until ownership is re-verified (prevents double-write). Re-verify to reconnect or hand back explicitly.',
  'takeover.reconnectBtn': 'Re-verify & reconnect',
  'takeover.explicitHandbackBtn': 'Hand back explicitly',
  'browserWatch.tabTitle': 'Read-only observe · {name}',
  'browserWatch.statusWatching': 'Observing',
  'browserWatch.statusTakingOver': 'Taking over',
  'browserWatch.pendingTag': 'Pending',
  'browserWatch.windowClosed': 'This window has been closed',
  'browserWatch.bannerReadonly': 'Read-only observing · Agent running (no input)',
  'browserWatch.bannerLiveTag': 'Live 200ms',
  'browserWatch.bannerDisconnected': 'Last frame (stale) · Disconnected',
  'browserWatch.zoomIn': 'Zoom in',
  'browserWatch.streamError': 'Stream failed to start; reopen from the background agent panel',
  'browserWatch.statusRestartGap': 'Stream disconnected: engine restarted, ticket & subscription expired — reopen from panel',
  'subagents.askHostSent': 'AskHost sent',
  'subagents.watchTip': 'Observe live session in Canvas (read-only)',
  'subagents.watchTipIdle': 'No active live session',
  'subagents.watchTipTakingOver': 'Taking over - read-only observe available',
  'subagents.watchTicketError': 'Observe not opened: {error}',
  // f1-send-queue (2026-10-19): pending-mark tooltip for offline-queued bubbles + queue overflow toast.
  'chat.pendingSend': 'Pending - auto-resends on reconnect',
  'input.queueOverflow': 'Message queue full (100): oldest message dropped',
  // Input-message-queue rollback batch (2026-10-23 author ruling: "use our earlier
  // queue design, from about two days ago"): the queue face is restored to its
  // 2026-10-21 form — row-level details (text / attachment thumbnails / Send Now /
  // Recall / Remove / drag reorder / click-to-expand) are back; the 2026-10-22
  // batches' header stopwatch / count / failure-count / bubble-context-menu action
  // keys retire with those faces (the recall button title has always been a literal
  // fallback; no chat.recall key ever existed).
  'chatQueue.dragReorder': 'Drag to reorder',
  'chatQueue.clickExpand': 'Click to expand',
  'chatQueue.clickCollapse': 'Click to collapse',
  // qattachvault (2026-10-21): explicit failed state for lost attachment payloads —
  // no silent loss: auto-send stops, bar note + red ! bubble mark + toast; recall and
  // re-add the file to resend.
  'input.queueAttachLost': 'Attachment file was lost (not saved before the page refreshed) — auto-send stopped. Recall it, re-add the file, then send',
  'input.queueAttachLostShort': 'Attachment lost · cannot auto-send',
  'input.pasteTooLarge': 'Pasted content too large (>300KB) - inserted as plain text instead',
  // copied-image-message batch (2026-12-21): copied conversation image recovery
  // hints (success banner / failure toast — images are never dropped silently).
  'input.pasteImagesAttached': 'Extracted {n} image(s) from the clipboard',
  'input.pasteImagesFailed': '{n} clipboard image(s) could not be extracted and were skipped — right-click the image, "Copy image", then paste again',
  'input.removeQueued': 'Remove',
  // fwdguard-impl (2026-09-17): gate hint for an empty-text + ref-only (forwarded)
  // frame — the gateway drops that shape silently (4055), so the composer blocks
  // the send and shows this line instead.
  'input.refOnlyHint': 'Add a line of text before sending',
  // @-mention project autocomplete (mention-routing batch, 2026-09-27): data
  // source = GET /api/projects (same source as the projects panel); copy covers
  // the popup's no-match state and its ARIA label only.
  'mention.title': 'Projects',
  'mention.noMatch': 'No matching projects',
  'mention.readOnly': 'Read-only',
  'mention.kindBot': 'Bot',
  'mention.kindFriend': 'Friend',
  'mention.kindGroup': 'Group',
  'mention.kindDevice': 'Device',
  'mention.deviceSelf': 'This device',
  'mention.deviceOnline': 'Online',
  'mention.deviceOffline': 'Offline',
  'mention.groupMembers': '{count} members',
  'botComplete.title': 'Mention targets',
  'botComplete.noMatch': 'No matching bots',
  // `#` todo-reference completion (todo name+detail batch, 2026-11-05).
  'todoComplete.title': 'Todos',
  'todoComplete.noMatch': 'No matching todos',
  'todoComplete.detailUnavailable': 'This todo is not in the current list',
  // Card-click leg (todo-card-click-left, 2026-11-18): never fail silently.
  'todoComplete.composerMissing': 'No input box to insert the reference into',
  'modal.newSession': 'New Session',
  'modal.sessionName': 'Session name',
  'modal.cancel': 'Cancel',
  'modal.create': 'Create',
  'modal.deleteSession': 'Delete Session',
  'modal.deleteConfirm': 'Delete',
  // === Entity icon semantics + main-agent section (20260824_entity-icons-visual-spec §6) ===
  // Nebula-retire batch (author order 2026-11-01): an unnamed root reads this generic
  // appellation; the mechanism key is never a display fallback (read point =
  // js/rootName.js#rootGenericName).
  'agent.rootGeneric': 'Default Bot',
  'agents.group.orchestrator': 'Orchestrator',
  'agents.group.standalone': 'Standalone Agents',
  'agents.badge.orchestrator': 'Orchestrator',
  'memory.title': 'Memory',
  'memory.agent': 'Agent',
  'memory.user': 'User',
  'memory.scopeAgent': 'Agent · Soul.md',
  'memory.scopeUser': 'User · User.md',
  'memory.edit': 'Edit',
  'memory.done': 'Done',
  'memory.emptyHint': 'No memory content yet',
  'memory.placeholder': '# Memory\n\nKey facts, decisions, context...',
  'memory.save': 'Save',

  // === Settings panel ===
  'settings.runtime': 'Runtime',
  'settings.thinkingMode': 'Thinking Mode',
  'settings.llmLog': 'LLM Logging',
  'settings.workSchedule': 'Freeze time (non-work hours)',
  // Self-explaining batch (2026-11-04, rule 8): the trailing "click Skip this freeze to
  // unfreeze immediately" taught an action the button label already carries (action-label
  // retention). What stays is the freeze-window fact.
  'settings.workScheduleOnHint': 'During a freeze window the agent parks after each tool round — no LLM calls (zero token cost) — and resumes automatically when the window ends. The input bar and mic are disabled during a freeze.',
  'settings.workScheduleOffHint': 'Off by default. When off, all agents work around the clock exactly as today.',
  'settings.addSegment': 'Add freeze segment',
  'settings.removeSegment': 'Remove segment',
  'settings.segmentLabel': 'Segment {n}',
  'settings.segmentEdit': 'Edit freeze window',
  'settings.scheduleInvalidTime': 'Time must be in HH:mm format',
  'settings.scheduleInvalidRange': 'Start and end must differ',
  'settings.scheduleEmpty': 'Add at least one freeze segment when enabled',
  'settings.segmentCrossMidnight': 'Crosses midnight · freezes into next day',
  'settings.scheduleSaved': 'Freeze schedule saved',
  'settings.scheduleSave': 'Save schedule',
  'settings.scheduleReset': 'Reset',
  'settings.scheduleDirtyHint': 'Unsaved edits · the freeze engine applies changes after Save',
  'settings.sttAdvanceTitle': 'STT advanced settings',
  'settings.sttConfiguredStatus': 'Cloud STT configured: {endpoint} · {model}',
  'settings.sttUnconfiguredStatus': 'Not configured — using the browser built-in recognizer (free)',
  'settings.sttEndpoint': 'STT endpoint',
  'settings.sttModel': 'Model',
  'settings.sttModelPlaceholder': 'e.g. whisper-1 (blank uses server default)',
  'settings.sttApiKey': 'API key',
  'settings.sttKeyConfigured': 'Configured',
  'settings.sttApiKeyPlaceholder': 'Stored locally only — never echoed back',
  'settings.sttApiKeyConfiguredPlaceholder': 'Configured · leave blank to keep (use Clear to remove)',
  'settings.sttHint': 'When configured, voice input is transcribed through this endpoint; clearing all fields reverts to the browser recognizer.',
  'settings.sttSave': 'Save STT config',
  'settings.sttClear': 'Clear config',
  'settings.sttSaved': 'STT config saved',
  'settings.sttCleared': 'STT config cleared — back to browser recognition',
  'settings.ttlAdvanceTitle': 'Tool result cleanup',
  'settings.ttlEnabled': 'Clean up old tool results',
  'settings.ttlEnabledHint': 'Results past the retention window and matching the criteria below are replaced with placeholders in model context (history is never touched)',
  'settings.ttlMinutesLabel': 'Retention window (minutes)',
  'settings.ttlMinutesHint': 'Results older than this may be cleaned up (default 60)',
  'settings.keepRecentLabel': 'Keep last N results',
  'settings.keepRecentHint': 'The most recent N results are never cleaned up (default 5)',
  'settings.ttlSave': 'Save cleanup config',
  'settings.ttlSaved': 'Cleanup config saved',
  'settings.ttlSaveFailed': 'Cleanup config save failed',
  'settings.ttlInvalidInt': '{field} must be an integer',
  'settings.ttlOutOfRange': '{field} must be between {min} and {max}',
  /* micOrb palette preset system (v8.3.0, design 20260902_micorb-presets-design.md) —
     "Appearance" section: base tone / state mapping / custom board. Preset
     display names live in the registry (zh/en), not in i18n keys. */
  'settings.appearance': 'Appearance',
  'settings.appearance.orbBase': 'Orb base palette',
  'settings.appearance.orbBaseHint': 'Preset board for the idle (brand) state; individual states can override it below.',
  'settings.appearance.stateMap': 'State color mapping',
  'settings.appearance.stateMapHint': 'Color is the state language: each of the nine states maps to a preset board. Changes apply instantly — nothing to save.',
  'settings.appearance.custom': 'Custom base palette',
  'settings.appearance.customHint': 'Override individual slots on top of a source preset; untouched slots inherit it. The custom board replaces the base board.',
  'settings.appearance.customSource': 'Source preset',
  'settings.appearance.customThemeDark': 'Dark board',
  'settings.appearance.customThemeLight': 'Light board',
  'settings.appearance.slotA': 'Base a · body color',
  'settings.appearance.slotB': 'Flow b · secondary swirl hue',
  'settings.appearance.slotC': 'Deep c · dark underlayer',
  'settings.appearance.restore': 'Restore slot',
  'settings.appearance.warnC': 'Too dark/gray: may look muddy in dark mode — raise the saturation',
  'settings.appearance.warnA': 'Base too dark: tone-lowered states (frozen/offline) may become unreadable',
  'settings.appearance.preview': 'Live preview (same render pipeline as the input-bar orb)',
  'settings.appearance.reset': 'Reset appearance',
  'settings.appearance.resetDone': 'Appearance settings reset',
  'settings.appearance.saveFailed': 'Local storage unavailable — changes apply to this session only',
  'stt.timeout': 'Transcription timed out, please retry',
  'manage.stop': 'Stop',
  // Confirmed manual cancel (author order 2026-11-28): cancelling a background
  // agent always asks first; the dialog names the target and the consequence.
  'manage.cancelTitle': 'Cancel this background agent?',
  'manage.cancelTarget': 'Target: {name}.',
  'manage.cancelConsequence': 'Cancelling terminates the agent immediately and cuts off in-flight tool calls and transfers. Work already produced is kept — use Retry to resume from its checkpoint.',
  'manage.cancelConfirm': 'Stop this agent',
  'manage.cancelKeep': 'Keep',
  // Fail closed (re-verify #3297): when the dialog cannot open, NOTHING was cancelled —
  // the click must say so instead of silently doing nothing (or silently cancelling).
  'manage.cancelUnavailable': 'Could not open the confirmation dialog — no stop request was sent. The agent is still running; please try again.',
  'manage.retry': 'Retry',
  'manage.stuck': 'Stuck · idle {secs}s',
  'manage.stuckAutoRestart': 'Stuck · auto-restarting',
  // Hard-recovery P7 (2026-09-07): labels mirror the action the backend actually performed
  'manage.stuckHardAbort': 'Stuck · force-aborting',
  'manage.stuckFailed': 'Stuck · needs manual attention (progress saved)',
  // #5247 (stuck auto-exit): auto-restart / freeze / notice-only when no adjudication card was raised
  'manage.stuckFrozen': 'Stuck · frozen — needs manual attention',
  'manage.stuckInconclusive': 'Stuck · progress unclear — notified only',
  'manage.stuckCannotRestart': 'Stuck · cannot auto-restart — notified only',
  // #5247 notice-card copy (WS stuckAutoNotice frame): placeholders {task} {tool} {secs} {restarts} {wake} {reason}
  'stuckNotice.frozenText': 'Task {task} is stuck in tool call {tool} for {secs}s; {restarts} auto-restart(s) produced no progress, so it is now frozen (not failed; state kept). Action needed: inspect why {tool} never returns, then wake {wake} or use the panel Wake button, or cancel and re-delegate.',
  'stuckNotice.inconclusiveText': 'Task {task} is stuck in tool call {tool} for {secs}s, but this tool has no progress signal, so progress cannot be judged — not auto-restarted. Action needed: inspect the task and decide whether to restart it manually.',
  'stuckNotice.cannotRestartText': 'Task {task} is stuck in tool call {tool} for {secs}s, but it cannot be auto-restarted: {reason}. Action needed: inspect the task and handle it manually.',
  // Sub-Agents panel (2026-08-25 subagents-panel spec) — state labels + empty state
  'subagents.header': 'Sub-agents · {count}',
  // Row-level delete / restore round buttons (author ruling 2026-11-26 17:09: no history
  // fold in the panel; each entry gets round buttons to delete or restore). Buttons are
  // icon-only on screen — these keys feed aria-label / title only.
  'subagents.rowActions': 'Row actions',
  'subagents.rowDelete': 'Remove this row',
  'subagents.rowStopDelete': 'Stop and remove',
  'subagents.rowDeleteTip': 'Cuts this row from the task ledger (it disappears on every device; the session transcript is untouched)',
  'subagents.rowStopDeleteTip': 'Stops this session (cancel request) and removes this row; the backend has no pause endpoint, so "pause" is this stop request',
  'subagents.rowRestoreTip': 'Restore this session (same id, continues the saved transcript)',
  // One-click clear of terminal rows (bg-lifecycle batch B1 · 2026-12-01: "one-click clear of
  // completed / cancelled rows")
  'subagents.clearTerminal': 'Clear ended',
  'subagents.clearTerminalTip': 'Cuts completed, cancelled and failed rows from the task ledger (they disappear on every device); pending-recovery and pinned rows are kept',
  'subagents.clearStale': 'Clear invalid',
  'subagents.clearStaleTip': 'Clears every "Invalid (pre-restart session)" row at once: ledger row cut + record retired (they disappear on every device; the record itself is kept)',
  'subagents.staleSince': 'Its session is gone (pre-restart session; no completed/failed/cancelled event)',
  'subagents.indicatorTitle': 'Background sub-agents',
  'subagents.cuActive': 'Controlling desktop',
  'subagents.status.running': 'Running',
  // Explicit waiting dock (Waiting): the row status word is "Docked, waiting"
  // (legacy Waiting snapshots without a declaration slot share the word; declared
  // standby rows use the standby word).
  'subagents.status.waiting': 'Docked, waiting',
  'subagents.status.waitingMerge': 'docked, waiting',
  // Delegate explicit standby (status-slot standby) — the row status word is
  // "Standby" (tooltip = what it declared it is waiting for).
  'subagents.status.standby': 'Standby (awaiting orders)',
  'subagents.status.idle': 'Idle',
  // #752 idle-subdivision: what an idle delegate is waiting on + long-idle badge.
  'subagents.waitingBg': 'waiting on {count} bg task(s): {desc} ({dur})',
  'subagents.waitingReceipts': 'waiting on {count} sub-agent receipt(s)',
  'subagents.longIdle': 'idle {mins} min, nothing in flight',
  // Stale background-agent panel batch (2026-11-08): the underlying task record went
  // terminal while the registry row lingered ⇒ the row says "Ended" explicitly and the
  // clock freezes at the real duration (implausible durations are rejected, not shown).
  'subagents.ended': 'Ended',
  'subagents.endedTip': 'This session has ended (its task record is terminal) — the duration is the real one and no longer ticks',
  'subagents.status.stuck': 'Stuck',
  'subagents.status.error': 'Failed',
  'subagents.status.frozen': 'Frozen',
  // stale-row batch (2026-12-05): no terminal event and the session is no longer in the
  // live registry — the only honest word for such a row (its only action is cleanup).
  'subagents.status.stale': 'Invalid (pre-restart session)',
  // 错误冻结批（2026-11-01）：delegate 错误冻结行面文案（徽标/原因 tooltip/唤醒）。
  'subagents.frozenBadgeWithReason': 'Frozen · {reason}',
  // freeze-notice policy batch (2026-11-05): provider faults are INFRASTRUCTURE faults,
  // not task failures — no upward report (the parent is starving too); the panel is the
  // status surface: "needs you" word + reason code + auto-resume count + wake entry.
  'subagents.frozenAwaitingYou': 'Frozen · {reason} (needs you)',
  'subagents.frozenAwaitingYouNoReason': 'Frozen · needs you',
  // frozen-auto-wake batch (2026-12-01): reason short name + human hint for
  // model-unavailable; the hint renders on the row's L3 line (not tooltip-only):
  // it retries automatically once the model config is fixed (FrozenAutoWake
  // fingerprint sweep), or wake it by hand.
  'subagents.frozenReasonModel': 'model unavailable (config error)',
  'subagents.frozenModelHint': 'It retries automatically once the model config is fixed, or click Wake',
  // Fix batch 2026-11-06: recoverable freezes (llm-failure / quota) are NOT your todo —
  // their word is "Recovering", kept visually distinct from real failures (needs you).
  'subagents.freezeRecovering': 'Recovering',
  'subagents.freezeRecoveringReason': 'Recovering · {reason}',
  'subagents.freezeRecoveringTip': 'The provider is temporarily unavailable (not a task failure, and nothing for you to do): the engine keeps retrying with backoff and switches to a usable provider, then resumes in the same session — finished work is not redone. Nothing is reported upward and no wake is needed.',
  'subagents.frozenInfraTip': 'Provider fault (NOT a task failure): the engine probes for recovery and resumes the SAME session by itself once a provider is serving again (from the checkpoint, finished work is not redone, capped attempts with growing gaps); press Wake to resume it right now. Nothing is reported upward — this panel is its status surface.',
  'subagents.frozenFormatRepairTip': 'The request was rejected on shape (tool_call_id pairing mismatch / too many images): the engine repairs the history and retries; if it cannot be repaired, wake it or switch models.',
  'subagents.frozenFormatNoAutoTip': 'The request was rejected on shape and cannot be auto-repaired — see the error text; wake it to retry, switch models, or cancel the task.',
  'subagents.frozenAutoResumes': 'auto-resumed {n} time(s)',
  'subagents.frozenAutoResumesSpent': 'auto-resume budget spent — needs you: top up / switch model / cancel',
  'subagents.providerFailureGroup': '{count} background tasks: provider unavailable · {provider}',
  // Item 3 (2026-11-23): once the recovery signal arrives the failure card greys out and is marked expired.
  'subagents.providerFailureExpired': '{provider} recovered · failure state of {count} task(s) expired',
  // Card-family consolidation batch (2026-11-23): recovery-expectation line on the
  // failure-group card face (llm-failure-card family).
  'subagents.providerFailureRecovering': 'Waiting to recover: the engine keeps retrying with backoff and probes provider recovery, then resumes the same session — not a task failure, nothing for you to do.',
  // Family-aware copy (2026-11-21 author ruling): "provider unavailable" is reserved for
  // the availability family; shape and config families say what actually went wrong.
  'subagents.providerFailureGroupShape': '{count} background tasks blocked by an invalid request/response format · {provider}',
  'subagents.providerFailureGroupConfig': '{count} background tasks need attention (auth/quota/model) · {provider}',
  // No attribution (#3343, 2026-11-29): no known family and no provider segment ⇒ say "waiting to recover (unattributed)", never claim a proven provider outage.
  'subagents.providerFailureGroupUnattributed': '{count} background tasks waiting to recover (unattributed) · {provider}',
  // Provable transport interruption (2026-11-29): our stream-inactivity watchdog / JDK chunked-stream read errors — a transport-layer fact, not a proven provider outage.
  'subagents.providerFailureGroupTransport': '{count} background tasks interrupted in transport (waiting to recover) · {provider}',
  'subagents.status.roundComplete': 'Round complete; available',
  'subagents.freezeDigestRecoverable': '{count} frozen (wakeable)',
  'subagents.freezeDigestNeedsHuman': '{count} frozen (needs you)',
  'subagents.frozenTip': 'Frozen: an engine/upstream fault stopped it in place — this is NOT a failure verdict. The session history, workspace with uncommitted changes and task-ledger row are all kept; press Wake (or mail its address) to continue in the SAME session (finished work is not redone).',
  'subagents.frozenReason': 'Reason: {reason}',
  'subagents.frozenDormantTip': 'Frozen for {hours}h with no wake (past the retention window the record is archived; transcript and workspace are kept).',
  'subagents.wake': 'Wake',
  'subagents.wakeTip': 'Continue in the same session context (history in place, finished work is not redone)',
  // name/address 批（2026-11-05）：地址 chip 的 tooltip 后缀（前面拼完整地址本身）。
  'subagents.copyAddress': 'copy address',
  'subagents.wakeFailed': 'Wake failed — record and transcript are kept; retry later',
  'subagents.frozenReasonLlm': 'LLM-layer failure',
  'subagents.frozenReasonTool': 'tool-layer failure',
  'subagents.frozenReasonEngine': 'engine fault',
  'subagents.frozenReasonQuota': 'quota-exhausted cancel',
  // Frozen-state honesty batch (2026-11-05): two presentation families —
  // auto-recovering (window / backoff / provider probe / checkpoint resume) says
  // what it is waiting for and gets NO button; needs-human (loop guard / error
  // freeze / escalated) says "Frozen" and carries the recovery entry.
  'subagents.freezeBadge': 'Frozen',
  'subagents.freezeBadgeWithReason': '{word} · {reason}',
  'subagents.freezeWindow': 'Waiting for the work window',
  'subagents.freezeAuto': 'Auto-recovering',
  'subagents.freezeWindowTip': 'Parked outside the work window: it resumes on its own when the window opens.',
  'subagents.freezeAutoTip': 'The engine is backing off / waiting for an external condition to clear: it resumes on its own; only a cancel stops it.',
  'subagents.freezeReasonLoop': 'loop guard',
  'subagents.freezeReasonLlmTransient': 'LLM-layer failure',
  'subagents.freezeReasonNetwork': 'network blip',
  'subagents.freezeReasonProviderDown': 'providers unavailable',
  'subagents.freezeReasonRestartRecovery': 'checkpoint resume',
  'subagents.freezeReasonWaitingNetwork': 'waiting for the network',
  'subagents.freezeReasonSchedule': 'work window',
  'subagents.status.done': 'Done',
  'subagents.status.doneTainted': 'Partially done',
  // Panel-tree batch (2026-10-29 ①): orphan-row origin chips (parent invisible,
  // row promoted top-level — "from …" attribution).
  'subagents.fromDelegate': 'from a finished delegate',
  'subagents.fromFlowNode': 'from an AgentFlow node',
  'subagents.fromSubagent': 'from a parent sub-agent',
  'subagents.orphanTip': 'Parent session no longer visible · {sid}',
  // Orphan-placement batch (2026-11-05 leg ③): head word of the standalone group
  // holding wild nodes (rows whose parent cannot be resolved). One fact word,
  // no explanation / no teaching sentence (self-explaining rule 8).
  'subagents.orphanGroup': 'No parent',
  // Three-generation panel batch (2026-11-06): root anchor (depth-0 tree base
  // label) + the decision-table state-② "parent absent" chip — fact words only.
  'subagents.rootAnchor': 'Root session',
  'subagents.hierarchyLevel': 'Level {level}',
  'subagents.parentAbsent': 'Parent absent',
  'subagents.parentAbsentTip': 'Parent session not currently shown · {sid}',
  // DAG dependency chip (face C): execution-order deps are not parent-child nesting.
  'subagents.dependsOn': 'after',
  'subagents.dependsOnTip': 'Execution dependencies (DAG): {deps}',
  // Panel-hierarchy batch (2026-10-31 ①): group-head collapse caret a11y/hover
  // text (flips with the collapsed state).
  'subagents.collapseGroup': 'Collapse subtasks',
  'subagents.expandGroup': 'Expand subtasks',
  // Term-unification batch (2026-11-06, author order "统一 根据英文"): the kind
  // chip word family is RETIRED — subagents.kindDispatcher / kindNode /
  // kindAgentflow are deleted. Identity/type badge words are author terms and
  // are not localised; single source = js/termWords.js (BADGE_WORDS). A locale
  // entry per language is exactly the second word table this batch removes
  // (that is how zh-CN ended up with its own translations). Gate:
  // scripts/check-badge-words.mjs.
  // Kept: the continuation badge for a terminal delegate whose chain is still
  // running (amber word + workflow icon; tooltip carries the live session count).
  'subagents.chainRunning': 'Chain running',
  'subagents.chainRunningTip': 'Delegate delivered, chain still running · {n} session(s)',
  // Task attribution badge (2026-09-27 taskbadge batch): hover tooltip of the
  // per-row `#id · title` badge
  'subagents.taskBadge': 'Task: {text}',
  // 执行器归属徽标（面板行信息补全批 2026-12-05）：`nebflow` = 平台内建执行器；外部
  // 执行器名逐字上屏。
  'subagents.executorBuiltin': 'Built-in',
  'subagents.executorTip': 'Executor: {name}',
  'manage.uptime': 'Up {time}',
  'manage.readonlyRoot': 'Root session agents are read-only (self-preservation guard)',
  'manage.readonlyFlow': 'Flow node agents are read-only',
  'manage.stopSent': 'Stop command sent',
  'manage.stopFailed': 'Stop failed',
  'manage.retrySent': 'Restart command sent',
  'stt.micDenied': 'Microphone permission denied — grant access from the browser address bar and retry',
  'stt.micBusy': 'Microphone is held by another app or tab (close apps using the mic, then retry)',
  'stt.micNoDevice': 'No microphone device found',
  'stt.noAudio': 'No audio captured — hold the mic button while speaking',
  'settings.thinkingEffort.off': 'Off',
  'settings.thinkingEffort.minimal': 'Minimal — fastest, lightest thinking',
  'settings.thinkingEffort.low': 'Low — light thinking',
  'settings.thinkingEffort.medium': 'Medium — balanced',
  'settings.thinkingEffort.high': 'High — deep thinking',
  'settings.thinkingEffort.max': 'Max — deepest thinking',
  // Thinking slot face (thinking-mode-gap phase 2, 2026-12-14)
  'thinking.slotFollow': 'Follow global default',
  'thinking.followDefault': 'Follow default',
  'thinking.tempTitle': 'Temp session default thinking',
  // Author 2026-12-14 10:15 "temp's model configurable like bot, no grey, no
  // follow-bot": tempModelFollow/tempModelFollowsEmpty retired with the disabled
  // model cell — the Temp row now uses the same configurable select as other
  // slots (empty-value fallback wording is the shared model.followsBotDefault).
  // Author 2026-12-14: annotation small-print keys retired with their UI surfaces
  // (floating-menu sub/mark, slot annotations, tempInfo); mapping stays backend-only.
  // thinking-config Phase 2 (2026-10-29) keys retired with the settings-panel-
  // fourfix batch ① (author: per-model thinking config must not exist) —
  // thinkingPerModel/Inherit/Effective/ForcedBadge/MediumMap removed with the
  // per-model control; the global settings.thinkingMode select is the single
  // configuration point.
  // === Settings-page permission-mode control (2026-09-12 batch) was deleted by
  // permshield F1 (2026-09-13): all 7 `settings.safetyMode*` keys went with it
  // (author re-ruling candidate B ① "delete the settings page"). The guidance now
  // lives on the shield: `bypass.title.*` (per-mode tooltip) + `bypass.modeSetGlobal`
  // (persistence feedback after a switch). The old `settings.safetyModeHint` text
  // ("…the shield … reverts to this setting after a restart") is gone with the
  // control — no dangling pointer to a non-existent entry is left.
  'settings.language': 'Language',
  'settings.messageDisplay': 'Message display',
  'settings.mainBlueMessages': 'Injected events',
  'settings.mainBlueMessagesHint': 'Show messages injected by system and external events',
  'settings.mainNonReport': 'Process rows',
  'settings.mainNonReportHint': 'Show tool calls, thinking and background-wait rows',
  'settings.autostart': 'Launch at Login',
  'settings.autostartUnsupported': 'Autostart is not supported in this runtime mode',
  'settings.autostartOn': 'Autostart enabled — {brand} will launch at login',
  'settings.autostartOff': 'Autostart disabled',
  // The settings.deviceStamp* keys (8) retired with the auto-tagging batch
  // (2026-10-26 author directive: source recognition is automatic) — the manual
  // naming/binding face is gone; deviceIdentity.js derives the roster binding.
  'settings.autostartFailed': 'Failed to update autostart',
  'slash.model': '/model — View or edit model configuration',
  // Slash plugin loading (slash-plugin-load batch 2026-12-21): `/` candidates list
  // plugins eligible for the current session (bot sessions: bot-type only; temp/
  // standard sessions: non-bot, non-canvas).
  'slash.pluginGroup': 'Load plugin',
  'slash.pluginBadge': 'plugin',
  'slash.pluginLoadedBadge': 'loaded',
  'slash.pluginNoSession': 'Open a session before loading plugins',
  'slash.pluginLoading': 'Loading {name}… (approve the confirmation card in the chat if one appears)',
  'slash.pluginMountedToast': '{name} loaded — effective from the next turn',
  'slash.pluginBotMountedToast': '{name} added to the Bot plugins — effective from the next turn',
  'slash.pluginMountedBubble': 'Plugin "{name}" was loaded via the / command; its tools and skills take effect in this session from the next turn.',
  'slash.pluginAlreadyToast': '{name} is already loaded',
  'slash.pluginFailedToast': 'Failed to load {name}: {reason}',
  'slash.title': 'Slash Commands',
  'settings.save': 'Save',
  'settings.saveFailed': 'Save failed',
  // cfgwrite ③ (2026-12-01, #3581 reason face): split save-failure tracks —
  // timeout (no server answer) vs explicit refusal (error frame carries the
  // server-side reason verbatim).
  'settings.saveFailedWithReason': 'Save failed: {reason}',
  'settings.saveTimeout': 'Save timed out: no response from the server, please try again',
  // jev-imagegen-align-llm batch (2026-11-02, contract §D.1): shared config
  // provider card keys — one copy for the LLM / Jev / imagegen faces; the
  // rendering single source is js/cfgProviderCard.js.
  'settings.cfgCard.addProvider': '＋ Add provider',
  'settings.cfgCard.deleted': 'Provider deleted',
  'settings.cfgCard.keyConfigured': 'Saved',
  'settings.cfgCard.keyMissing': 'Not configured',
  // Endpoint readout (author 2026-11-18: configured endpoints must be visible in
  // settings). Configured ⇒ the card shows the URL; unconfigured ⇒ this line.
  'settings.cfgCard.endpointDefault': 'Default endpoint',
  'settings.cfgCard.models': '{n} models',
  'settings.cfgCard.emptyHint': 'No provider yet — fill in the form below and save.',
  // (jev-retire batch 2026-11-16: the whole settings.jev* key family — enabled
  // switch / health badge / 20-key config face / test button — was removed with
  // the JeV retirement; the block spanned jev-panel-threefix + the D.2 face.)
  // settings-panel batch D (2026-10-28): STT master switch (absent = on —
  // existing behavior untouched; off = the whole STT face collected).
  'settings.sttEnabled': 'Enable speech-to-text',
  'settings.sttEnabledHint': 'Off = STT fully disabled: the mic entry and all dictation entries are collected, and the engine transcription leg refuses too. Default on (existing behavior unchanged).',
  'settings.sttDisabledStatus': 'Disabled',
  'stt.disabled': 'Speech-to-text is disabled in Settings',
  // ── recording panel batch 2a (2026-12-14): Settings "recording transcription engines"
  // section + engine list + editor. Mirrors the zh-CN key set one-to-one. ──
  'recording.engine.title': 'Recording transcription engines',
  'recording.engine.summaryNone': 'Not configured',
  'recording.engine.summaryLoading': 'Loading…',
  'recording.engine.summaryError': 'Load failed',
  'recording.engine.summaryDefault': 'Default · {name}',
  'recording.engine.summaryNoDefault': '{n} engines · no default',
  'recording.engine.listHint': 'The service that turns recordings into text; separate from dictation.',
  'recording.engine.add': 'Add engine',
  'recording.engine.empty': 'No engine yet. Add one before transcribing a recording.',
  'recording.engine.roleLabel': 'Role',
  'recording.engine.roleHint': 'When the default cannot be reached, the backup is used.',
  'recording.engine.roleDefault': 'Default',
  'recording.engine.roleBackup': 'Backup',
  'recording.engine.roleNone': 'No role',
  'recording.engine.roleDefaultOption': 'Default engine',
  'recording.engine.roleBackupOption': 'Backup engine',
  'recording.engine.roleNoneOption': 'No role',
  'recording.engine.untested': 'Not tested',
  'recording.engine.testedOk': 'Connected',
  'recording.engine.testedOkMs': 'Connected · {ms}',
  'recording.engine.testedOkLine': 'Connected · {ms}',
  'recording.engine.testedFail': 'Unreachable',
  'recording.engine.testedProbeSuffix': ' (short-audio probe: the engine reports no health endpoint)',
  'recording.engine.configured': 'Configured',
  'recording.engine.credentialMissing': 'No credential',
  'recording.engine.credentialMissingHint': 'This engine has no credential yet; fill the API key or access token and save.',
  'recording.engine.nameLabel': 'Name',
  'recording.engine.namePlaceholder': 'e.g. Self-hosted transcription',
  'recording.engine.protocolLabel': 'Protocol',
  'recording.engine.endpointLabel': 'Endpoint',
  'recording.engine.endpointPlaceholder': 'https://your-host/v1/audio/transcriptions',
  'recording.engine.modelLabel': 'Model (optional)',
  'recording.engine.modelPlaceholder': 'e.g. MOSS-Transcribe-Diarize (exact name)',
  'recording.engine.apiKeyLabel': 'API key (optional)',
  'recording.engine.apiKeySaved': 'Saved',
  'recording.engine.apiKeyPlaceholder': 'Stored in the local secret store only',
  'recording.engine.apiKeyKeepPlaceholder': 'Saved · leave blank to keep',
  'recording.engine.apiKeyHint': 'Leave blank for a self-hosted service.',
  'recording.engine.appIdLabel': 'AppID (legacy console, optional)',
  'recording.engine.appIdPlaceholder': 'AppID from the Volcano console',
  'recording.engine.tokenLabel': 'Access token (optional)',
  'recording.engine.volcanoHint': 'Access token or API key, either one; both come from the Volcano console.',
  'recording.engine.cloudNotice': 'With this protocol, recordings are uploaded to {vendor}.',
  'recording.engine.openaiNotice': 'Self-hosted services (including MOSS) use this one.',
  'recording.moss.hint': 'Copy the deployment prompt and hand it to your local AI to deploy MOSS and connect Stand.',
  'recording.moss.copyBtn': 'Copy local MOSS deployment prompt',
  'recording.moss.copiedToast': 'Deployment prompt copied',
  'recording.moss.copyFailedToast': 'Copy failed — copy the text manually',
  'recording.engine.capsDefault': 'Protocol default capabilities',
  'recording.engine.capsTested': 'Measured capabilities',
  'recording.engine.capsUnsupported': 'unsupported',
  'recording.engine.newTitle': 'New transcription engine',
  'recording.engine.editTitle': 'Edit transcription engine',
  'recording.engine.testBtn': 'Test connection',
  'recording.engine.testing': 'Testing…',
  'recording.engine.testNeedsSave': 'Save the engine first, then test it.',
  'recording.engine.saveBtn': 'Save',
  'recording.engine.saving': 'Saving…',
  'recording.engine.deleteBtn': 'Delete',
  'recording.engine.deleteConfirmBtn': 'Click again to delete',
  'recording.engine.cancelLabel': 'Back to list',
  'recording.engine.savedToast': 'Engine saved',
  'recording.engine.deletedToast': 'Engine deleted',
  'recording.engine.errNameRequired': 'Give the engine a name.',
  'recording.engine.errEndpointRequired': 'Fill in the endpoint.',
  'recording.engine.errEndpointScheme': 'The endpoint must start with http:// or https://.',
  'recording.engine.errInvalidTitle': 'The engine configuration is invalid',
  'recording.engine.errNotFoundTitle': 'This engine no longer exists',
  'recording.engine.errRoleConflictTitle': 'Default and backup must differ',
  'recording.engine.errRoleConflictHint': 'Give backup to another engine first, then make this one the default.',
  'recording.engine.openSettings': 'Configure transcription engines',
  'recording.protocol.openai': 'OpenAI',
  'recording.protocol.volcano': 'Volcano',
  'recording.protocol.tianguo': 'Tongyi Tingwu',
  'recording.protocol.tencent': 'Tencent Cloud',
  'recording.protocol.unavailable': 'Not yet tested; not selectable',
  'recording.vendor.volcano': 'Volcano Engine (Doubao Speech)',
  'recording.capability.diarization': 'Speakers',
  'recording.capability.timestamps': 'Timestamps',
  'recording.capability.terms': 'Term list',
  'recording.capability.voiceprint': 'Voiceprints',
  'recording.status.queued': 'Queued',
  'recording.status.submitting': 'Submitting',
  'recording.status.running': 'Transcribing',
  'recording.status.completed': 'Done',
  'recording.status.failed': 'Failed',
  'recording.status.cancelled': 'Cancelled',
  'recording.err.authTitle': 'Sign in first',
  'recording.err.authHint': 'Sign in and retry.',
  'recording.err.noEngineTitle': 'No transcription engine configured',
  'recording.err.noEngineHint': 'Add an engine in Settings and make it the default.',
  'recording.err.unreachableTitle': 'The engine cannot be reached',
  'recording.err.unreachableHint': 'That machine may be off, or its service not started; another engine can be used.',
  'recording.err.authFailedTitle': 'The endpoint rejected the credential',
  'recording.err.authFailedHint': 'Check the API key and the remaining quota.',
  'recording.err.credentialTitle': 'This engine has no credential',
  'recording.err.credentialHint': 'Add the API key or access token in Settings.',
  'recording.err.notGrantedTitle': 'The key is valid, but the service is not enabled',
  'recording.err.notGrantedHint': 'Enable recording-file recognition in the Doubao console; do not re-enter the key.',
  'recording.err.tooLongTitle': 'The recording exceeds the engine duration limit',
  'recording.err.tooLongHint': 'Split the recording and submit it in parts.',
  'recording.err.truncatedTitle': 'The transcript was truncated',
  'recording.err.truncatedHint': 'Treat it as failed and rerun a shorter recording.',
  'recording.err.publicUrlTitle': 'This engine accepts public URLs only',
  'recording.err.publicUrlHint': 'Host the recording at a publicly reachable address first.',
  'recording.err.fileRequiredTitle': 'No audio file',
  'recording.err.fileRequiredHint': 'Upload the audio, then import it.',
  'recording.err.uploadNotFoundTitle': 'The audio file is gone',
  'recording.err.formatTitle': 'The engine does not accept this format',
  'recording.err.formatHint': 'Try WAV or MP3.',
  'recording.err.ffmpegTitle': 'ffmpeg is missing locally; cannot convert',
  'recording.err.ffmpegHint': 'Convert to WAV before uploading.',
  'recording.err.voiceprintUnavailableTitle': 'No voiceprint for this speaker',
  'recording.err.voiceprintUnavailableHint': 'Use an engine that returns voiceprints, or rename the speaker manually.',
  'recording.err.voiceprintNotFoundTitle': 'That voiceprint no longer exists',
  'recording.err.alreadyRunningTitle': 'This recording is already transcribing',
  'recording.err.alreadyDoneTitle': 'Transcription already finished',
  'recording.err.cancelledTitle': 'Cancelled',
  'recording.err.interruptedTitle': 'Transcription interrupted by a restart',
  'recording.err.interruptedHint': 'The recording is kept; just retry.',
  'recording.list.title': 'Recordings',
  'recording.list.loading': 'Loading...',
  'recording.list.loadFailed': 'Cannot load recordings ({code})',
  // #5766: soft (non-error) notice after an in-store ghost row is dropped.
  'recording.list.ghostRemoved': 'This recording no longer exists and was removed from the list.',
  'recording.list.empty': 'No recordings yet - hit Import to add an audio file.',
  'recording.list.speakerCount': '{n} speakers',
  'recording.list.segmentCount': '{n} segments',
  'recording.list.engineBackup': '{name} (backup)',
  'recording.list.backupBadge': 'backup',
  'recording.list.progressEta': '{pct}% - about {eta} left',
  'recording.list.progressOnly': '{pct}%',
  'recording.list.errorLine': 'Error code: {code}',
  'recording.list.runningNote': 'In progress - can be deleted when finished',
  'recording.list.captureLockNote': 'Recording in progress - list swipe and delete are locked',
  'recording.doc.title': 'Transcript',
  'recording.doc.actionsLabel': 'Transcript actions',
  'recording.doc.loading': 'Loading this recording...',
  'recording.doc.loadFailedTitle': 'Cannot open this recording',
  'recording.doc.runningNote': 'Transcribing - the text will appear here when it finishes.',
  'recording.doc.emptyNote': 'This recording has no transcript yet.',
  'recording.doc.unknownSpeaker': 'Unknown speaker',
  'recording.doc.truncatedWarn': 'The engine hit its length limit; the transcript may be incomplete.',
  'recording.doc.failedTitle': 'Transcription failed',
  'recording.doc.errNotGrantedHint': 'The Volcano account has not enabled transcription; enable it in the console and retry.',
  'recording.doc.errGenericHint': 'Transcription did not finish; try again with another engine.',
  'recording.doc.exportBtn': 'Export Markdown',
  'recording.doc.forwardBtn': 'Send to an agent',
  'recording.doc.retryBtn': 'Retry',
  'recording.doc.cancelBtn': 'Cancel transcription',
  'recording.doc.deleteBtn': 'Delete',
  'recording.doc.renameBtn': 'Rename',
  'recording.doc.exportedLine': 'Exported: {path}',
  'recording.doc.forwardEmpty': 'This recording has no transcript to send yet.',
  'recording.action.more': 'More actions',
  'recording.action.export': 'Export',
  'recording.rename.title': 'Rename recording',
  'recording.rename.placeholder': 'Recording title',
  'recording.rename.nameRequired': 'Title cannot be empty.',
  'recording.delete.title': 'Delete this recording?',
  'recording.delete.desc': 'The audio file and transcript for "{title}" will be permanently deleted and cannot be recovered.',
  'recording.delete.confirm': 'Delete',
  'recording.summary.label': 'Organize',
  'recording.summary.action': 'Organize',
  'recording.summary.busy': 'Organizing…',
  'recording.summary.retry': 'Re-organize',
  'recording.summary.original': 'Transcript',
  'recording.summary.view': 'Minutes',
  'recording.summary.empty': 'The summary came back empty; try again.',
  'recording.voiceprint.title': 'Voiceprints',
  'recording.voiceprint.close': 'Close',
  'recording.voiceprint.rowActions': 'Voiceprint actions',
  'recording.voiceprint.renameBtn': 'Rename',
  'recording.voiceprint.deleteBtn': 'Delete',
  'recording.voiceprint.deleteConfirmBtn': 'Confirm delete',
  'recording.voiceprint.saveBtn': 'Save',
  'recording.voiceprint.cancelBtn': 'Cancel',
  'recording.voiceprint.empty': 'No voiceprints yet: register a speaker from a recording and the same voice is recognised next time.',
  'recording.voiceprint.speechLabel': 'speech {time}',
  'recording.voiceprint.sourceLabel': 'from {title}',
  'recording.voiceprint.registerTitle': 'Register a voiceprint',
  'recording.voiceprint.registering': 'Registering...',
  'recording.voiceprint.registerBtn': 'Register',
  'recording.voiceprint.registerEmpty': 'No registrable recording: transcribe one with speakers first.',
  'recording.voiceprint.registerHint': 'The speaker needs at least {min} of speech to register.',
  'recording.voiceprint.recordingLabel': 'Recording',
  'recording.voiceprint.speakerLabel': 'Speaker',
  'recording.voiceprint.nameLabel': 'Name',
  'recording.voiceprint.namePlaceholder': 'e.g. Alice',
  'recording.voiceprint.nameRequired': 'A name is required.',
  // settings-panel batch #2/#3 (2026-10-28): imagegen settings section — two
  // faces (seal OFF hint / seal ON config face) + debug badge.
  'settings.imagegenNotCompiled': 'Not compiled in (zero-trace release build)',
  'settings.imagegenNotCompiledHint': 'This build was made without STAND_IMAGEGEN, so the image generation face is entirely absent; this slot is status-only. Start a dev build with STAND_IMAGEGEN=1 to enable it.',
  'settings.imagegenEnabled': 'Enable image generation',
  // settings-panel-fourfix batch ③ (2026-10-29 author orders: "keep it lean";
  // "the frontend must never show 引用/keyRef/secrets-pointer wording"): the
  // engine-internal long hints (EnabledHint/KeyHint/MissingKeyHint) and the
  // keyRef keys (KeyRef/KeyRefRequired/KeySave) are removed wholesale — the
  // face is a plain "type API key, save" flow; the pointer name is invisible.
  // jev-imagegen-align-llm batch (2026-11-02, contract §D.3): imagegen provider
  // name / empty-state hint — 3 keys.
  'settings.imagegenTypePlaceholder': 'Choose an adapter type',
  'settings.imagegenModel': 'Model',
  'settings.imagegenModelPlaceholder': 'Model ID',
  'settings.imagegenBaseUrl': 'Custom endpoint (optional)',
  'settings.imagegenBaseUrlPlaceholder': 'Empty = adapter default endpoint',
  'settings.imagegenKeySaveFailed': 'Save failed ({code})',
  'settings.imagegenModelRequired': 'Model is required',
  'settings.imagegenTypeRequired': 'Choose an adapter type first',
  'settings.imagegenNameRequired': 'Enter a provider name first',
  'settings.imagegenNameInvalid': 'Provider name allows letters/digits/._- only',
  // settings-panel-jev-imagegen batch (2026-10-29, author order: give JeV and
  // imagegen the same test-availability button the LLM face has). The JeV button
  // left with the JeV retirement (2026-11-16); imagegen = two levels (light
  // probe + one minimal real generation).
  'settings.imagegenTestBtn': 'Test availability',
  'settings.imagegenTestTitle': 'Light probe: key resolution + upstream reachability (models endpoint)',
  'settings.imagegenGenBtn': 'Run one minimal generation',
  'settings.imagegenGenTitle': 'Hits the upstream for real: one generation at the smallest size / lowest quality (artifact goes to the temp dir)',
  'settings.imagegenGenRunning': 'Generating… (seconds to tens of seconds)',
  'settings.imagegenProbeModelsAbsent': 'Upstream reachable (models face absent, HTTP {code}) — auth unverified; run the minimal generation for the authoritative verdict',
  // settings-panel batch B (2026-10-28): per-model connectivity test.
  'provider.testModelTitle': 'Connectivity test: one minimal real call to this model',
  'provider.testRunning': 'Testing…',
  'provider.testModelOk': 'OK ({ms}ms)',
  'provider.testModelFailedHttp': 'Test failed (HTTP {code})',
  // provider-quota-chip batch (2026-12-13): provider card plan-quota badge
  // (reads POST /api/provider/quota; unsupported faces / failures inject nothing).
  'provider.quota.kind.fiveHour': '5h',
  'provider.quota.kind.weekly': 'Wk',
  'provider.quota.kind.monthlyTools': 'Mo tools',
  'provider.quota.kind.monthlyTotal': 'Mo total',
  'provider.quota.kind.monthlyCode': 'Mo code',
  'provider.quota.kind.budget': 'Budget',
  'provider.quota.resetAt': 'resets ',
  'provider.quota.totalSpend': 'total ',
  'provider.quota.budgetDuration': 'budget window',
  'provider.testModelFailedIo': 'Network error — engine unreachable',
  // executors panel (executor-registry batch, 2026-10-03)
  'executors.hint': 'Delegate runs tasks on the default executor below. Detection scans PATH and common install prefixes; external CLIs run headless in their project directory.',
  'executors.empty': 'No executors registered.',
  'executors.defaultBadge': 'default',
  'executors.disabledBadge': 'off',
  'executors.detected': 'detected',
  'executors.notDetected': 'not installed',
  'executors.builtIn': 'built-in',
  'executors.adapterPending': 'Adapter pending — detection only for now.',
  'executors.setDefault': 'Set default',
  // (The 'settings.save' / 'settings.saved' pair that used to repeat here was a
  // byte-identical duplicate of the pair above — removed 2026-10-03 so the
  // locale object is duplicate-key clean; JS keeps the LAST value, and both
  // copies were identical, so this is behaviour-preserving.)
  'settings.providers': 'Providers',
  'settings.webSearch': 'Web Search & Fetch',
  'settings.webSearchActive': 'Active provider',
  'settings.webSearchStatus': 'Status',
  'settings.webSearchStatusBuiltin': 'Built-in (default)',
  'settings.webSearchStatusReady': 'Active',
  'settings.webSearchStatusMissingKey': 'Missing API key',
  'settings.webSearchStatusDown': 'Unavailable',
  'settings.webSearchProviderBuiltin': 'Built-in (default)',
  'settings.webSearchCapZhipu': 'Search + Fetch',
  'settings.webSearchCapDeepSeek': 'Search + Fetch',
  'settings.webSearchCapKimi': 'Search + Fetch',
  'settings.webSearchCapOpenAi': 'Search (Fetch uses built-in)',
  'settings.webSearchCapAnthropic': 'Search + Fetch',
  'settings.webSearchCapMiniMax': 'Search (Fetch uses built-in)',
  'settings.webSearchEmptyList': 'No external web providers added. Using built-in search & fetch.',
  'settings.webSearchKeyOk': 'API Key set',
  'settings.webSearchKeyMissing': 'No API Key',
  'settings.webSearchAddTitle': 'Add Web Provider',
  'settings.webSearchEditTitle': 'Edit Web Provider: {name}',
  'settings.webSearchModalName': 'Label (optional)',
  'settings.webSearchModalNamePlaceholder': 'Leave blank to use vendor name',
  'settings.webSearchModalType': 'Vendor',
  'settings.webSearchModalPlan': 'Access plan',
  'settings.webSearchPlanZhipuCoding': 'Coding Plan (MCP)',
  'settings.webSearchPlanZhipuPayg': 'Pay-as-you-go API',
  'settings.webSearchPlanMiniMaxCn': 'China (minimaxi.com)',
  'settings.webSearchPlanMiniMaxGlobal': 'Global (minimax.io)',
  'settings.webSearchTypeZhipu': 'Zhipu / BigModel (Search + Fetch)',
  'settings.webSearchTypeDeepSeek': 'DeepSeek (Search + Fetch)',
  'settings.webSearchTypeKimi': 'Kimi / Moonshot (Search + Fetch)',
  'settings.webSearchTypeOpenAi': 'OpenAI (Search)',
  'settings.webSearchTypeAnthropic': 'Claude / Anthropic (Search + Fetch)',
  'settings.webSearchTypeMiniMax': 'MiniMax (Search)',
  'settings.webSearchNameRequired': 'Please enter a valid provider name',
  'settings.webSearchTest': 'Test connection',
  'settings.webSearchSaved': 'Web search settings saved',
  'settings.webSearchSaveFailed': 'Save failed',
  'settings.webSearchTestFail': 'Test failed',
  'settings.webSearchKeyRequired': 'Please enter a valid API key',
  'settings.providersSummary': '{n} configured providers',
  // Author 2026-12-14 10:27: panel title becomes "Models" and the "{n} session
  // classes" count line is gone — modelsSummary and the dead modelChainTitle
  // key (zero consumers) are removed; the entry row uses DisclosureTitle.
  // Provider type labels (provider-add-tabs batch, 2026-11-06): English originals
  // by the terminology-unification ruling — identical value in both locales.
  'settings.providerType.llm': 'LLM',
  'settings.providerType.imagegen': 'Image generation',
  'settings.providerTypesError': 'Could not load provider types',
  'settings.providerTypesDrift': 'A provider type is not wired into the panel',
  'settings.enabled': 'Enabled',
  'settings.cfgCard.saved': 'Saved',
  'settings.cfgCard.keyReentryPlaceholder': 'Configured — re-entering overwrites',
  'settings.cfgCard.keyPlaceholder': 'Enter the key value…',
  // secrets-frontend (2026-09-27): the settings-page entry row opens the
  // standalone secrets dialog (js/secretsPanel.js) — one key for title + button.
  'settings.secrets': 'Secrets',
  // secrets-ui-redesign (2026-10-08 design handoff): the entry row becomes a
  // glass row card — row name "Manage secrets" + an "{n} secrets" subtitle +
  // a count pill (the count is read off GET /api/secrets, metadata only).
  'settings.secretsManage': 'Manage secrets',
  'settings.secretsCount': '{n} secrets',
  'settings.secretsNone': 'No secrets yet',
  // 配置面风格统一批②（2026-10-31 作者令）：设置页顺序节（/model 顺序编辑器
  // 同款内容面，两份共享同一状态/保存通道）。
  // 精简批（作者令 2026-11-01）：标题「模型回退链」→「模型选择顺序」；说明
  // 压到一行以内（超长删繁就简，不再折行）。
  // Author 2026-12-14 10:27: value unified to "Models" (same word as model.title,
  // which changes from "Model Configuration" to "Models" so entry and panel share
  // one name in English).
  'settings.modelChainDisclosureTitle': 'Models',
  // Author report 2026-12-14 (residual cleanup batch): settings.modelChainSectionHint died with
  // its hint row, and settings.modelRulesTitle / settings.modelRulesHint died when the rules
  // editor moved to the /model panel — all three had zero consumers and are deleted at the root
  // (anti-resurrection pin = RETIRED_KEYS in tests/model-chain-slim.spec.mjs).
  'modelRules.source': 'Source',
  'modelRules.diagramEmpty': 'No rules yet.',
  'modelRules.draftLabel': 'Rule draft',
  'modelRules.referenceTray': 'Rule node references',
  'modelRules.referenceMissing': 'Invalid: node no longer exists',
  'modelRules.referenceInvalidText': '[Invalid reference · {label} · {reason}]',
  'modelRules.referenceRemove': 'Remove reference {label}',
  'modelRules.referenceLimit': 'At most 8 nodes can be referenced',
  'modelRules.stage': 'Stage preview',
  'modelRules.apply': 'Apply',
  'modelRules.reject': 'Reject',
  'modelRules.retry': 'Retry action',
  'modelRules.stagedDiff': 'Staged diff (vs saved)',
  'modelRules.noChanges': 'No changes.',
  'modelRules.errLine': 'Line {line}',
  'modelRules.loading': 'Loading…',
  'modelRules.loadError': 'Script does not parse; evaluation disabled',
  'modelRules.loadFailed': 'Failed to load rules',
  'modelRules.saveFailed': 'Save failed',
  'modelRules.modeSaved': 'Mode saved',
  'modelRules.applied': 'Applied',
  'modelRules.rejected': 'Validation failed; not saved',
  // The whole settings "switch" era (2026-11-21) is retired: the toggle and its two current-state
  // lines (model.modeSeparateHint / model.modeStateUnified / model.modeStateSeparate) and the
  // category tabs (settings.modelRoleTabs) are deleted at the root in the 2026-12-14 residual
  // cleanup batch (the full-sentence note settings.modelModeUnifiedNote retired earlier).
  // /model panel (modelcfg Phase 1)
  'model.title': 'Models',
  'model.modeUnified': 'All follow default Bot',
  'model.modeSeparate': 'Per-role',
  'model.mainChain': 'Bot default chain',
  'model.addModel': 'Add model',
  // fallback-abolition batch (author order 2026-11-06 20:36): the order face is
  // retired — one model per class; failure = invalid state + silent wait.
  'model.orderNote': 'One model per class — no automatic failover (a failed model marks the session invalid; it waits silently)',
  'model.followers': 'Followers',
  'model.followsBotDefault': 'Follows the agent default',
  'model.independent': 'Independently configured',
  'model.makeIndependent': 'Configure independently',
  'model.restoreFollow': 'Re-follow the default',
  'model.restoreFollowConfirm': 'Re-following clears this role\u2019s own chain; the Bot default chain ({chain}) will apply. Continue?',
  'model.effectivePreview': 'Effective chain (live preview)',
  'model.kernelNote': 'Kernel sessions are per-delegation; chain changes apply from the next turn',
  'model.errDuplicate': 'Model already in chain',
  'model.unavailable': 'Currently unavailable ({reason})',
  'model.healthFiltered': 'filtered by health',
  // model-schedule-unavailable batch: panel gray-out / annotation face.
  'model.scheduleRestrictedTitle': 'Unavailable {windows} — skipped automatically inside the window',
  'model.scheduleRestrictedSuffix': 'unavailable {windows}',
  'model.saved': 'Saved',
  'model.divergedBar': '{roles} configured independently; unaffected by the primary chain',
  'model.divergedView': 'View',
  'model.seedNote': 'Not configured — select an explicit model to enable requests',
  'model.singleModelNote': 'Single model: on failure the session is marked invalid and waits silently — switch it from the sub-agent panel or the dialog',
  'model.loadFailed': 'Failed to load',
  'model.rateLimited': 'Too many requests. Retrying in {n} seconds.',
  'model.rateLimitedExhausted': 'Too many requests. Please retry later.',
  // Ledger #937: panel-wide degraded face (all role reads failed — silent-dead
  // panel fix). Hint names the two real causes + the recovery path.
  'model.loadFailedHint': 'Not signed in, or the engine is unreachable — sign in (see the top banner), then retry.',
  'model.retry': 'Retry',
  'model.roleBotDefault': 'Bot default model',
  // After the three-class convergence batch (2026-12-11) only two role names remain — bot-default
  // and subagent (ROLE_KEY in modelPanel.js:162 maps exactly those two). The old four/five-class
  // role names (model.roleExecutor / roleKernel / roleGeneral / roleNode) had zero consumers and
  // are deleted at the root in the 2026-12-14 residual cleanup batch.
  'model.roleSubagent': 'Subagent',
  'model.smallLlm': 'Small LLM',
  'model.defaultBot': 'Agent default',
  // Status line (author order 2026-12-14 phase 2, verbatim zh "Bot 会话默认走此模型"): the
  // 12:43 batch retired duplicated grey lines on the other cards; this sentence was asked for
  // by name, so it comes back in this batch.
  'model.defaultBotStatus': 'Used by Bot sessions by default',
  'model.defaultBotInfo': 'Covers all Bot sessions by default. Used whenever a Bot profile or individual session (including document temp sessions) has no explicit override.',
  'model.fieldModel': 'Model',
  'model.fieldThinking': 'Thinking',
  'model.subagentMovedHint': 'Subagent models are set on each Bot profile page.',
  'model.defaultSmallLlmInfo': 'Covers lightweight, fast background tasks (such as auto-titling, summaries, memory extraction, and helper judgments). Falls back to the agent default model when unset.',
  'model.infoLabel': '{label} info',
  'bot.subagentModel': 'Subagent default model',
  'bot.subagentModelFollow': 'Follow global subagent default',
  // Bot default executor (#5146): dropdown lists only locally installed executors; empty = follow global executor.default.
  'bot.defaultExecutor': 'Default executor',
  'bot.defaultExecutorFollow': 'Follow global default',
  'bot.defaultExecutorFollowDesc': 'Use the global default executor',
  'bot.defaultExecutorVersion': 'Version {version}',
  'bot.defaultExecutorLoading': 'Detecting local executors…',
  'bot.defaultExecutorUnavailableOption': 'Current value unavailable (not detected on this machine)',
  'bot.defaultExecutorUnavailableHint': '"{id}" is unavailable: install its CLI and add it to PATH, then reopen this profile.',
  'bot.defaultExecutorNoneInstalled': 'No installed executors detected on this machine. Install an executor CLI and add it to PATH, then reopen this profile.',
  'bot.defaultExecutorNoExternalHint': 'No external executor detected. To use one, install its CLI and reopen this profile.',
  'bot.defaultExecutorProbeFailed': 'Could not read local executors. Reopen this profile to retry.',
  'bot.profileSaved': 'Saved',
  // Apply-scope readout (author order 2026-12-14 phase 2: changing the model on a Bot
  // profile asks the two-way question first; the answer shows under the row as
  // "Selected: … (applied on save)" and is only written by the page-level ✓ save).
  'bot.subagentScopeNewOnly': 'New dispatches only',
  'bot.subagentScopeWithRunning': 'Also switch running',
  'bot.subagentScopeReadout': 'Selected: {scope} (applied on save)',
  // Bot-level thinking field (thinking-mode-gap phase 2, 2026-12-14); same-day author
  // order "Bot profile only adjusts the subagent model": the main-session thinking row
  // and its key bot.mainThinking retired — main-session thinking lives in Settings →
  // Model config → "Bot default model" row's thinking-effort control.
  'bot.subagentThinking': 'Subagent thinking',
  // Residual-cleanup batch (2026-12-14): settings.modelDefaultsSectionHint has zero consumers in
  // every tree (grep hits only the locale files themselves), so the dead key retires with the rest;
  // feat/base 27a8f20fd only rewrote its wording on dead copy — that wording change goes with the key.
  // (Simplification batch made the same deletion independently; both sides agree — the key is gone.)
  'model.viaSlash': 'Edit with the /model command',
  'model.currentRun': 'Running',
  'model.switchConfirmTitle': 'Confirm model switch',
  'model.switchConfirmMessage': 'Switch "{role}" to "{model}". Choose whether to apply only to new dispatches or also switch currently running tasks.',
  'model.switchConfirmMessageWithCount': 'Switch "{role}" to "{model}". {count} running task(s) are currently active — choose how to apply:',
  'model.switchConfirmMessageNoRunning': 'Switch "{role}" to "{model}". No tasks are currently running; the new model will apply to future dispatches.',
  'model.switchNewOnly': 'New dispatches only',
  'model.switchAlsoRunning': 'Also switch running',
  'model.switchCancel': 'Cancel',
  // jev-imagegen-align-llm batch (2026-11-02, contract §D.4): /model groups =
  // pointer switchers ("which provider this config section uses"), NOT agent
  // model chains. (The JeV group left with the JeV retirement, 2026-11-16.)
  'model.groupImagegen': 'Image generation',
  'model.groupSwitch': 'Switch',
  'model.groupSwitched': 'Switched to {name}',
  'settings.editRawJson': 'Edit Raw JSON',
  'settings.reload': 'Reload',
  // 件四 · settings identity card localization (author ruling 2026-11-02: avatar on
  // top, one capsule below with username + email; the capsule opens the profile page).
  // zh/en added **symmetrically** (14 keys x 2 files).
  'settings.identityNotSignedIn': 'Not signed in',
  'settings.identityBound': 'Linked',
  'settings.identityNotBound': 'Not linked',
  'settings.identityUnknown': 'Unknown',
  'settings.avatarChangeUnavailable': 'The account service does not offer an avatar upload endpoint yet — the image was not uploaded.',
  'settings.profileSelf': 'Profile',
  'settings.profileClose': 'Close',
  'settings.profileUsername': 'Username',
  'settings.profileNickname': 'Nickname',
  'settings.profileEmail': 'Email',
  'settings.profileGithub': 'GitHub binding',
  'settings.profileGoogle': 'Google binding',
  'settings.profileReadonlyNote': 'Everything below is a live reading from the account service; the client caches nothing and fills nothing in.',
  'settings.accountServiceUnavailable': 'The account service does not offer this endpoint yet, so it cannot be edited in the app.',
  'settings.connection': 'Connection',
  'settings.connected': 'Connected',
  'settings.disconnected': 'Disconnected',
  'settings.updateChannel': 'Update Channel',
  'settings.updateStatus': 'Version Status',
  'settings.checkingUpdate': 'Checking for updates…',
  'settings.upToDate': 'Up to date',
  'settings.updateAvailable': 'Update available',
  'settings.channelSwitchAvailable': 'Channel version',
  'settings.updateCheckFailed': 'Update check failed',
  'settings.retryCheck': 'Retry',
  'settings.recheckUpdate': 'Check Again',
  'settings.updateNow': 'Update',
  'settings.updating': 'Updating…',
  'settings.updateStarted': 'Update started, restarting…',
  'settings.updateFailed': 'Update failed',
  // Update-check / update-run key groups (settings.checkUpdate/checking/upToDate/
  // updateAvailable/updateNow/updating/updateLater/updateError + update.phase.*/
  // update.versions/update.impact/update.receipt.*/update.reason.*/update.source.*)
  // removed with the auth-trim batch (2026-10-20 author ruling): the settings-page
  // update feature is retired; unified update detection moves to the website later.

  // The whole "Restart Service" copy chain was removed with the settings-ios-rows
  // batch (2026-11-06 author ruling): restart.phase.* and the four settings.restart*
  // keys have zero consumers left (the sole consumer, the #restart-status line, was
  // removed in the same batch). The backend WS `restart` command stays (other
  // consumers remain); the frontend has no emit face for it.
  'settings.fileCache': 'File cache',
  'settings.fileCacheClear': 'Clear file cache',
  'settings.fileCacheClearConfirm': 'Confirm clear?',
  'migration.panelRowTitle': 'Data Pack',
  'migration.claimBannerTitle': '{n} local project(s) ready to reclaim',
  'migration.claimBannerDesc': 'Folders exist locally—reclaim to resume. Non-project flow maps with source absolute paths need reopening if data root differs.',
  'migration.claimBtn': 'Reclaim Local Projects',
  'migration.claimingBtn': 'Reclaiming…',
  'migration.claimedSuccess': 'Reclaimed {n} local project(s)',
  'migration.claimedNone': 'No local projects need reclaiming',
  'migration.reclaimPreviewTitle': 'Reclaim Local Projects Preview',
  'migration.reclaimPreviewLoading': 'Scanning projects…',
  'migration.reclaimWillChangeTitle': 'Projects to be updated',
  'migration.reclaimWillChangeEmpty': 'No projects need updating',
  'migration.reclaimSkippedTitle': 'Protected / skipped projects',
  'migration.reclaimColProject': 'Project',
  'migration.reclaimColCurrentDevice': 'Current device',
  'migration.reclaimColTargetDevice': 'Target device',
  'migration.reclaimColReason': 'Reason',
  'migration.reclaimReasonRemoteOrigin': 'Remote origin protected (not overwritten)',
  'migration.reclaimReasonWorkspaceMissing': 'Workspace directory does not exist locally',
  'migration.reclaimConfirmBtn': 'Confirm Reclaim',
  'migration.reclaimCancelBtn': 'Cancel',
  'migration.reclaimUndoBtn': 'Undo Reclaim',
  'migration.reclaimUndoingBtn': 'Undoing…',
  'migration.reclaimUndoSuccess': 'Restored {n} project(s) from backup',
  'migration.retentionTitle': 'What will be packed',
  'migration.barRetained': 'Tier A · Always included',
  'migration.barEphemeral': 'Tier B · With history toggle',
  'migration.barExpired': 'Tier C · Excluded',
  'migration.allSessions': 'Include all past background sessions',
  'migration.allSessionsHint': 'Off: essential data only (history is not kept on the server). On: also cold archives, delegate attachments and social mirrors.',
  'migration.exportBtn': 'Export Data Pack',
  'migration.importBtn': 'Import Data Pack',
  'migration.previewBtn': 'Preview Contents',
  'migration.loading': 'Scanning…',
  'migration.previewLoading': 'Scanning data directory…',
  'migration.previewError': 'Failed to load preview',
  'migration.exportTitle': 'Export Data Pack',
  'migration.exportDirLabel': 'Destination folder',
  'migration.exportDirPlaceholder': 'Select a local folder (defaults to Desktop)',
  'migration.choosePathBtn': 'Choose Path',
  'migration.exportPassLabel': 'Set protection passphrase',
  'migration.exportPassConfirmLabel': 'Confirm passphrase',
  'migration.exportPassHint': 'Used to unlock saved secrets inside the data pack.',
  'migration.exportPassMismatch': 'Passphrases do not match',
  'migration.exportPassEmpty': 'Please enter a protection passphrase',
  'migration.exportStartBtn': 'Start Export',
  'migration.exportingBtn': 'Exporting…',
  'migration.exportDoneTitle': 'Data pack ready',
  'migration.exportDoneDesc': 'Saved to the local path below:',
  'migration.exportBlockedTitle': 'Cannot Start Data Export',
  'migration.exportBlockedMsg': 'All running agents must be stopped before starting data export.',
  'migration.exportBlockedHint': 'The following agents or background tasks are still running:',
  'migration.importBlockedTitle': 'Cannot Start Data Import',
  'migration.importBlockedMsg': 'All running agents must be stopped before starting data import.',
  'migration.importTitle': 'Import Data Pack',
  'migration.importFileLabel': 'Data pack file',
  'migration.importFilePlaceholder': 'Select a local Stand data pack (.tar.gz)',
  'migration.chooseFileBtn': 'Choose File',
  'migration.importPassLabel': 'Enter protection passphrase',
  'migration.importPassHint': 'Used to unlock secrets inside the pack (up to 3 attempts).',
  'migration.importVerifyBtn': 'Verify & Import',
  'migration.importVerifyingBtn': 'Verifying…',
  'migration.importingBtn': 'Importing…',
  'migration.importAttemptsLeft': 'Incorrect passphrase. {n} attempt(s) remaining.',
  'migration.importAttemptsExhausted': '3 failed passphrase attempts. Please close and double-check your passphrase.',
  'migration.importConfirmTitle': 'Local Data Detected',
  'migration.importConfirmDesc': 'Existing local data was detected. Continuing will create a full backup of your current local data before importing.',
  'migration.importConfirmContinue': 'Continue Import',
  'migration.importDoneTitle': 'Data Pack Imported',
  'migration.importDoneEmptyDesc': 'No prior local user data was present; import completed safely.',
  'migration.importDoneBackupDesc': 'Your previous local data was backed up to the path below before importing:',
  'migration.copyPathBtn': 'Copy Path',
  'migration.copiedPathBtn': 'Copied',
  'migration.step1': 'Verify Stand data pack format and integrity',
  'migration.step2': 'Verify passphrase and unlock secrets',
  'migration.step3': 'Check local data state (direct import if empty, backup first otherwise)',
  'migration.step4': 'Write chats, projects, and task records',
  'migration.step5': 'Refresh search index and bind local projects',
  'migration.previewTitle': 'Export Preview',
  'migration.previewTierATitle': 'Tier A · Always Included (User Data)',
  'migration.previewTierBTitle': 'Tier B · Included When History Toggle Is On',
  'migration.previewTierBOn': 'History toggle ON: will be packed',
  'migration.previewTierBExcluded': 'Not counted',
  'migration.previewDefaultTotal': 'Pack size (default toggle)',
  'migration.previewAllHistoryTotal': 'With all history enabled',
  'migration.previewColDir': 'Directory',
  'migration.previewColSize': 'Size',
  'migration.previewColEngine': 'Storage engine',
  'migration.previewColMethod': 'Snapshot method',
  'migration.previewColDetail': 'Notes / reason & consequence',
  'migration.cancel': 'Cancel',
  'migration.close': 'Close',
  'workspacePicker.selectFile': 'Select This File',
  'settings.fileCacheEntries': 'items',

  // Provider card fields
  'provider.baseUrl': 'Base URL',
  'provider.models': 'Models',
  'provider.remove': 'Remove',
  'provider.removeConfirm': 'Remove provider "{name}"?',
  'provider.removeNamed': 'Remove provider {name}',
  'provider.edit': 'Edit Provider: {name}',
  'provider.add': 'Add Provider',
  'provider.id': 'Provider ID',
  'provider.idPlaceholder': 'e.g. openai, zhipu',
  'provider.keyPlaceholder': 'Leave as *** to keep existing',
  'provider.keyRequired': 'API Key is required for new providers',
  'provider.required': 'Required',
  'provider.protocol': 'Endpoint format',
  'provider.idRequired': 'Provider ID is required',
  'provider.noSpaces': 'Provider ID cannot contain spaces',
  'provider.baseUrlRequired': 'Base URL is required',
  'provider.modelRequired': 'At least one model with a non-empty ID is required',

  // chain-ctxbound: contextWindow entrance bound check (paired with the engine clamp)
  'provider.ctxInvalid': 'Model {id}: context window must be a whole number ≥ 1 (got "{value}")',
  'provider.ctxExceedsModel': 'Model {id}: context window {value} exceeds the maximum {max} reported for this model',
  'provider.ctxExceedsCeiling': 'Model {id}: context window {value} exceeds the supported ceiling {max}',
  'provider.ctxDefaulted': 'Context window left empty for {ids}; saved with the default {def}',
  'provider.ctxClampedToMax': 'Model {id}: the default 1,000,000 exceeds the reported maximum; saved as {max}',
  // provider-model-autofill batch C: autofill source + read-only vision badge title
  'provider.ctxPrefilled': 'Model {id}: context window prefilled as {value} from {source}',
  'provider.ctxSourceProvider': 'provider response',
  'provider.ctxSourceCatalog': 'built-in catalog',
  'provider.ctxSourceTitle': 'Context window source: {source} (editable)',
  'provider.visionBadgeTitle': 'Vision capability (display only) · source: {source}',
  // model-schedule-unavailable batch: provider-level ONLY (config-single-source
  // batch, author ruling ④ 2026-11-05). Always-on copy = label + empty-state
  // fact ("No restriction"); the explanation lives in the `?` hover hint (⑤).
  'provider.unavailableWindows': 'Unavailable windows',
  'provider.unavailableWindowsHint': 'Applies to every model of this provider; cross-midnight as 23:00-07:00',
  'provider.maxConcurrentActors': 'Max concurrent actors',
  'provider.maxConcurrentActorsPh': 'Empty = unlimited',
  'provider.maxConcurrentActorsInvalid': 'Max concurrent actors must be a positive integer',
  'provider.unavailableWindowsPlaceholder': 'HH:mm-HH:mm',
  'provider.unavailableWindowsInvalid': 'Invalid unavailable window: "{value}" (expected HH:mm-HH:mm, start ≠ end)',
  'provider.unavailableWindowsEmpty': 'No restriction',
  'provider.unavailableWindowsAdd': 'Add unavailable window',
  'provider.unavailableWindowsDaysReadonly': 'By weekday · hand-edited, read-only',
  'provider.unavailableWindowsDays': 'Active weekdays',

  // ── Time wheel picker (time-wheel-picker impl batch 2026-11-03; single source js/timeWheel.js) ──
  'timewheel.titleRange': 'Select time range',
  'timewheel.titlePoint': 'Select time',
  'timewheel.cancel': 'Cancel',
  'timewheel.confirm': 'Done',
  'timewheel.sepTo': 'to',
  'timewheel.editRange': 'Edit time range',
  'timewheel.editPoint': 'Edit time',
  'timewheel.crossDay': 'Crosses midnight: ends at {to} the next day (valid, same as the current cross-midnight semantics)',
  'timewheel.equalError': 'Start and end cannot be equal (a zero-length window is meaningless and the backend rejects it)',
  'timewheel.exactInput': 'Type exact HH:mm',
  'timewheel.startHour': 'Start hour',
  'timewheel.startMin': 'Start minute',
  'timewheel.endHour': 'End hour',
  'timewheel.endMin': 'End minute',
  'timewheel.hourUnit': 'h',
  'timewheel.minUnit': 'm',
  'timewheel.dateLabel': 'Date',
  'timewheel.daysLabel': 'Active weekdays',
  'timewheel.everyDay': 'Every day',
  'timewheel.mon': 'Mo',
  'timewheel.tue': 'Tu',
  'timewheel.wed': 'We',
  'timewheel.thu': 'Th',
  'timewheel.fri': 'Fr',
  'timewheel.sat': 'Sa',
  'timewheel.sun': 'Su',
  'timewheel.presetAllDay': 'All day',
  'timewheel.presetNight': 'Night 23–08',
  'timewheel.presetDay': 'Day 09–18',
  'timewheel.presetAfternoon': 'Afternoon 14–18',
  'timewheel.deadline': 'Due time',
  // Date mode (search-page-density 2026-11-21): search page's Date tab wheel.
  'timewheel.titleDate': 'Pick a date',
  'timewheel.yearUnit': 'year',
  'timewheel.monthUnit': 'month',
  'timewheel.dayUnit': 'day',

  // Model fields in modal
  'model.idPlaceholder': 'Model ID',
  'model.contextPlaceholder': 'Context',
  'model.add': '+ Add Model',

  // Provider model-list auto-fetch (B1)
  'provider.fetchModels': 'Fetch model list',
  'provider.fetchingModels': 'Fetching model list…',
  'provider.fetchModelsLoaded': '{count} models fetched — pick from the dropdown',
  'provider.fetchModelsFailed': 'Could not fetch the model list — enter it manually',
  'provider.modelSelectPlaceholder': 'Select a model…',
  'provider.keyValid': 'key valid',

  // === Mail delivery mode badges ===
  'mailDelivery.queue': 'Queue',
  'mailDelivery.immediate': 'Immediate',
  'mailDelivery.queueTitle': 'Queue: processed one by one after the current task finishes',
  'mailDelivery.immediateTitle': 'Immediate: injected into the conversation right away',
  // 根收件镜像次级标签（Mail 根收件串显修复批 2026-12-01，裁定 A）：开关打开时镜像腿
  // 写入非收件会话流的注入行（mirror 键在场）⇒ 来源标签行尾渲染（正文/附件照常全量）。
  'mirrorBadge.rootInbox': 'Root-Inbox Mirror',
  'mirrorBadge.rootInboxTitle': 'Mirrored from the root inbox of session {sid} (this session is not the recipient)',
  // === Cross-device Nebula mail (device-mail batch, 2026-09-15) ===
  // Blue-bubble label of an injected `agent_mail` (backend source='deviceMail';
  // {device} = the peer's from_device display name).
  'deviceMail.fromDevice': '{agent} from {device}',
  'deviceMail.injectFailed': 'Cross-device {agent} mail from {device} could not be injected after {attempts} attempts — nothing was injected (see logs).',
  // mailmodel batch (2026-09-25): the mailType.* label table was removed — the
  // Mail tool's `type` parameter is retired; pending-mail tags render the raw
  // protocol type (flowViewers.js).

  // === Session context menu ===
  'ctx.markUnread': 'Mark as unread',
  'ctx.pin': 'Pin',
  'ctx.unpin': 'Unpin',
  'ctx.moveToFolder': 'Move to folder',
  'ctx.removeFolder': 'Remove from folder',
  'ctx.noFolders': 'No folders available',
  'ctx.rename': 'Rename',
  'ctx.newSubfolder': 'New subfolder',
  'ctx.moveOut': 'Move out of folder',
  'ctx.deleteFolder': 'Delete folder',
  'ctx.selectAll': 'Select all ({count})',
  'ctx.deselectAll': 'Deselect all',
  'ctx.batchDelete': 'Delete {count} selected sessions',
  'ctx.batchCancel': 'Cancel selection',
  'ctx.setProjectRoot': 'Set project directory',
  'ctx.editRules': 'Edit rules',
  'ctx.createRules': 'Create rules',

  // === Rules ===
  'rules.title': 'Project Rules',
  'rules.placeholder': 'Enter project rules for this folder...\nSub-folders automatically inherit parent rules.',
  'rules.delete': 'Delete',

  // === Path ===
  'path.root': 'Root',

  // === Session sidebar ===
  'session.namePlaceholder': 'Session name...',
  'session.delete': 'Delete this session',
  'session.dropDelete': 'Drop to delete',
  'session.dropDeleteCount': 'Drop to delete {count} sessions',
  // Conversation head unification batch (件二+件三, 2026-11-02): accessible name of
  // the top-right "more" button (icon-only).
  'session.more': 'More',
  'session.deviceDesc': 'Device description',
  'folder.newPlaceholder': 'New folder name…',

  // === Delete modals ===
  'delete.sessionTitle': 'Delete Session',
  'delete.sessionMsg': 'Delete session "{name}"?',
  'delete.batchTitle': 'Batch Delete Sessions',
  'delete.batchMsg': 'Delete {count} selected session{s}?',
  'delete.folderTitle': 'Delete Folder',
  'delete.folderMsg': 'Delete folder "{name}"?\nSessions inside will be moved to root.',

  // === Chat area ===
  // freezetimeout B2 · §16 verbatim table (source of truth = diagnosis §5): the
  // error-semantics 'Response timed out' becomes the status-semantics
  // 'Still processing'; two new stillProcessing keys are added.
  'chat.timeout': 'Still processing',
  'chat.stillProcessing': 'Still processing — no new progress yet',
  'chat.stillProcessing.interrupt': 'Interrupt and retry anyway',
  // freezetimeout obsfix micro-batch ① (author order: "truthful copy in the
  // true-dead state") — new §16 verbatim entry for the watchdog's true-dead
  // branch (ladder topped out ∧ (socket closed ∨ no liveness evidence)), which
  // replaces the inherited 'chat.timeout' ("Still processing") — showing
  // "still processing" on a dead connection contradicts the state (verdict
  // O-1). The frozen 'chat.timeout' value is untouched ⇒ the slow branch and
  // the backend timeout-frame path are unchanged.
  'chat.connectionLost': 'Connection lost — click to retry',
  'chat.retry': 'Retry',
  // A-branch scroll-follow convergence: new-message pill (N = message rows
  // added since the user left the bottom).
  'chat.newMessages': '↓ {n} new messages',
  // Back-to-bottom (single-implementation batch 2026-11-06, js/scrollPill.js):
  // no unread, just scrolled far enough up (distance-to-bottom >= SHOW_AFTER_PX)
  // — the same pill's second arm.
  'chat.backToBottom': 'Back to bottom',
  // "N unread - jump to the earliest unread" (unreadjump batch 2026-12-05; the
  // author asked for Feishu's one-tap unread jump). Same wording for the pill's
  // count arm and the conversation-list entry (one thing, one sentence); hidden
  // at zero (see scrollPill / renderUnreadJumpEntry).
  'chat.unreadJump': '{n} unread',
  // Search jump return pill (author order 2026-11-01, searchReturnPill.js):
  // anchor live => back to the pre-jump reading spot; anchor gone => honest
  // degrade to the latest message.
  'chat.backToPrevPosition': 'Back to where you were',
  'chat.backToLatest': 'Back to latest',
  'chat.confirm': 'Confirm',
  'chat.answeredViaChatInput': 'Answered via chat input',
  'chat.cancel': 'Cancel',
  'chat.allow': 'Allow',
  'chat.deny': 'Deny',
  // Desktop-write confirm card (cu-write-card batch 2026-12-02; sample approved):
  // question derives per verb; allow button names the action class explicitly.
  'chat.allowToolWrite': 'Allow this desktop {action}?',
  'chat.allowExecute': 'Allow execution',
  // Decision-card answerable batch (2026-12-14): fallback "Continue" label for
  // HumanDecision cards — backend options win when present; this key only covers
  // legacy frames without options (same text as the engine default option).
  'chat.decisionContinue': 'Continue (do not interrupt this turn)',
  // Decision-card plain copy (author ruling 2026-12-14 19:51, user tone): mechanism
  // details (empty-burn detection / freeze / worktree / gate names) go to logs only.
  'chat.decisionTitle': 'This task is stuck — it needs your decision',
  'chat.decisionContinueRun': 'Continue',
  'chat.decisionAbandon': 'Abandon task',
  'chat.decisionStuck': 'It has made no progress for {n} turns in a row, so it has stopped and is waiting for you. Continue picks up right where it stopped; Abandon task ends it — files it already wrote are kept.',
  // cardguard (author ruling 2026-09-17 · #687①): a tool result carrying the
  // card sentinel is no longer dumped through the <pre> fallback ⇒ it takes the
  // card path, and this placeholder when extraction fails (raw text never in DOM).
  'chat.toolCardUnavailable': 'Card content unavailable (raw data not rendered)',
  // Tool-card fold toggle (ui-unification-20261103-chat-stream): long output
  // collapses by default; the toggle names the full line count and mirrors
  // aria-expanded. Process-leak fix (2026-11-04): the collapsed face is now a
  // single summary line — the line count/copy ride the title (accessible, no
  // visual noise) and the default face renders no preview body at all.
  'chat.toolExpandMore': 'Expand all {n} lines',
  'chat.toolCollapse': 'Collapse',
  // Failure status word (process-leak fix, 2026-11-04): the summary line must
  // show success/failure — failure is spelled out (success rides the check
  // icon; printing "succeeded" on every card is noise).
  'chat.toolStatusFailed': 'failed',
  // Tool-card image ref chip (tool-card-image-face batch, 2026-11-04): a tool
  // card is a summary face — images fold into a "🖼 N image(s)" reference that
  // opens the lightbox; never rendered inline.
  'chat.toolImgRef': '🖼 {n} image(s)',
  // pop-upgrade batch (2026-10-03): Pop artifact faces (media stack / file cards)
  'chat.popExpand': 'Expand {n}',
  'chat.popCollapse': 'Collapse',
  'chat.viewLargeImage': 'View full size',
  'chat.popOpenCanvas': 'Open in Canvas',
  'chat.popFailed': '{n} path(s) could not be shown',
  // The failed-media placeholder NOTE (缺陷 D fix, 2026-10-03): a Pop image /
  // video that failed to load (payload path unresolvable, or the re-minted
  // ticket also failed) had NO visible sign in a Pop row — the only placeholder
  // rule in chat.css targeted `.bubble.ai img`. The face now carries a dashed
  // box plus this plain-text line, in both window roles. `{name}` is the item's
  // display name; it renders as a trailing "— name" only when there is one.
  'chat.popMediaFailed': 'Media failed to load',
  // Escalation chain (author boundary ① "keep the escalation chain"): permshield
  // F1 retargeted the upgrade to the **global persisted** mode (same path as the
  // shield) ⇒ no "this time only" semantics; state global + survives a restart.
  'chat.permRequestNotDiff': 'Requested changes, not an actual file diff',
  'perm.detail.realdiff.title': 'Actual file diff (previewed at request time)',
  'perm.detail.realdiff.newFile': 'New file (all additions, {lines} lines)',
  'perm.detail.realdiff.unavailable': 'Actual file diff unavailable: ',
  // Desktop-write card fact slots (cu-write-card batch): summary note / gate row /
  // scope row / card-foot host-check note. Typed/keyed values never hit the card
  // (engine actionSummary and the client fallback agree: counts only).
  'perm.detail.write.summaryNote': 'Action summary (parameters credential-masked; sensitive values never shown)',
  'perm.detail.write.gateLabel': 'Desktop write gate · per-action confirm',
  'perm.detail.write.action.type': 'typing',
  'perm.detail.write.action.click': 'click',
  'perm.detail.write.action.key': 'key press',
  'perm.detail.write.action.scroll': 'scroll',
  'perm.detail.write.action.focus': 'focus',
  'perm.detail.write.hostNote': 'host-list targets are refused with no card',
  'perm.detail.write.footNote': '⚠ Target windows are pre-checked against the host list; password-field / payment / system-settings targets never get a card — the action is refused and audited.',
  'perm.detail.write.chars': '({n} chars · masked)',
  'perm.detail.write.keys': '({n} keys · masked)',
  'perm.detail.write.focusLine': 'currently focused control in the target window',
  'chat.permUpgradeAutoEdits': 'Allow and switch to auto-edits',
  'chat.permUpgradeAutoEditsDesc': 'This session becomes auto-edits: applies to this session only and persists across restarts',
  'chat.permUpgradeAutoAll': 'Allow and switch to auto-all',
  'chat.permUpgradeAutoAllDesc': 'This session becomes auto-all: applies to this session only and persists across restarts',
  'chat.permUpgradeApplied': 'This session switched to {mode}: still in force after a restart',
  'chat.other': 'Other...',
  'chat.frozenNoTime': 'Frozen · waiting to resume',
  'chat.frozenShort': 'Frozen · {time} resume',
  // Frozen-state honesty batch (2026-11-05): auto-recovering footer wording —
  // "Frozen" is the needs-a-human label, a backoff/window wait is not it.
  'chat.freezeAutoTile': 'Retrying · {reason}',
  'chat.freezeWindowTile': 'Waiting for the work window',
  'chat.skipFreeze': 'Skip this freeze',
  /* Mic bubble orb v8 state labels (#419, spec §10.2). */
  'chat.micOrb.idle': 'Idle',
  'chat.micOrb.listening': 'Dictating…',
  'chat.micOrb.processing': 'Transcribing…',
  'chat.micOrb.nebulaBusy': '{agent} working',
  'chat.micOrb.bgAgents': 'Background agents running',
  'chat.micOrb.frozen': 'Frozen',
  'chat.micOrb.frozenError': 'Freeze error',
  'chat.micOrb.micError': 'Microphone error',
  'chat.micOrb.offline': 'Offline',
  /* Composer capsule batch (author order 2026-12-06 09:22): model switch chip +
     status chip under the voice orb. Status words map 1:1 to the real sources in
     js/composerCapsules.js statusSnapshot(); idle = no activity. The bg-agents
     state (same-day 19:24 order) carries the row count: the chip is a fixed 72px
     box, so the on-screen word stays short and the full sentence lives only in
     the tooltip (composer.status.bgAgentsFull). */
  'composer.status.title': 'Session status (source: engine runtime mirror)',
  'composer.status.idle': 'Idle',
  'composer.status.working': 'Working',
  'composer.status.stopping': 'Stopping…',
  'composer.status.queued': 'Queued',
  'composer.status.waiting': 'Awaiting',
  'composer.status.compacting': 'Compacting',
  'composer.status.offline': 'Offline',
  'composer.status.error': 'Error',
  'composer.status.frozen': 'Frozen',
  'composer.status.bgAgents': '{n} bg',
  'composer.status.bgAgentsFull': '{n} background agent(s) running',
  'composer.modelChip.noModel': 'No model',
  'composer.modelChip.title': 'Current model — click to switch',
  'composer.modelChip.back': '‹ Providers',
  'composer.modelChip.markOff': 'off',
  'composer.think.title': 'Thinking effort',
  'composer.think.chip': 'Think · {label}',
  'composer.safety.title': 'Permission level',
  'composer.safety.confirmEdits': 'Confirm edits',
  'composer.safety.autoEdits': 'Auto edits',
  'composer.safety.autoAll': 'Auto all',
  'settings.safetyDefaultLabel': 'Default permission mode',
  'settings.safetyDefaultInfoTitle': 'Default permission mode',
  'settings.safetyDefaultInfoBody': 'Global default sets the baseline for new sessions and Bots without an explicit override: Confirm edits (every Write/Edit/Bash call needs approval), Auto edits (auto-allow file writes, Bash still needs approval), Auto all (auto-allow all). Bot defaults and session overrides take precedence; Delegates spawned by a Bot inherit the source session or Bot permission level.',
  'settings.safetyDefaultSaved': 'Default permission mode updated',

  'composer.think.level.minimal': 'Minimal',
  'composer.think.level.low': 'Low',
  'composer.think.level.medium': 'Medium',
  'composer.think.level.high': 'High',
  'composer.think.level.max': 'Max',
  /* Error-recovery family (frozen-error-recovery plan §4.3/§4.4) — amber
     "recovering" language, never "frozen". Reason keys map to FreezeReason
     wire names. */
  'chat.errorRecovering.llmTransient': 'LLM service unavailable',
  'chat.errorRecovering.network': 'Network interrupted',
  'chat.errorRecovering.providerDown': 'All model services unavailable',
  'chat.errorRecovering.restartRecovery': 'Previous run interrupted',
  'chat.errorRecovering.loop': 'loop detected',
  /* #692 (2026-10-21): waiting-network = exponential-backoff wait for network /
     provider recovery (5s→15s→45s→… capped 5min, never terminal). Say what we
     are waiting FOR — this is an explicit state, not a silent stall. */
  'chat.errorRecovering.waitingNetwork': 'Waiting for network/provider recovery',
  'chat.loopFrozenStrip': 'Loop detected · the same action kept failing — no auto-recovery, retry or cancel the task',
  'chat.errorRecoveringStrip': 'Recovering · {reason} · {retry}',
  'chat.errorRecoveringStripNoRetry': 'Recovering · {reason}',
  'chat.errorRecoveringRetryCount': 'retry {n}',
  'chat.errorRetry': 'Retry now',
  'chat.recovery.retry': 'Retry',
  'chat.recovery.release': 'Dismiss',
  'chat.recovery.releaseFreezeTitle': 'Unfreeze (skip this freeze window)',
  'chat.errorRetryNoText': 'Nothing to resend',
  'chat.errorRetryNoTextTitle': 'This session has no text message you sent, so there is nothing to resend. Type in the input box and send to wake it.',
  'chat.errorAbandon': 'Cancel task',
  'chat.errorRestartContinue': 'Restart & continue',
  'chat.errorWait': 'Keep waiting',
  'chat.errorWaitRemaining': 'Waiting for decision · {m} min left',
  'chat.errorEscalatedTitle': 'Awaiting decision · {agent} recovery failed',
  'chat.errorEscalatedMeta': '{reason} · {retry} · {level}',
  'chat.errorEscalatedLevel': 'level {n}',
  'chat.errorEscalatedEscalation': 'Awaiting decision',
  'chat.errorTileRetry': 'Retrying',
  'chat.errorTileWaiting': 'Waiting',
  'chat.typeAnswer': 'Type your answer...',
  'chat.failedRender': 'Failed to render options. Please try again.',
  'askUser.viewCompare': 'View in Canvas',
  // AskUser attachments batch (chain-askuser-enhance-impl, 2026-10-02) — the
  // top-level `attachments` render as clickable rows on the whole-ask layer.
  // 🔴 Draft: author word-for-word review (§16 freeze gate) before it takes
  // effect; effective on the next restart window (static assets are served
  // from inside the jar).
  'askUser.attachmentsTitle': 'Attachments',
  'askUser.attachmentPreview': 'Preview {name}',
  'askUser.attachmentDownload': 'Download {name}',
  // ui-unification-20261103-askuser-attach batch (2026-11-04, IMG_1725): the
  // attachment area unifies with the input strip + embedded media stack + source
  // tag + folding; the unavailable state carries a REASON tier and an action
  // (the bare "unavailable" wording retires per ⑤a).
  'askUser.attUnavailable_missing': 'File missing or moved',
  'askUser.attUnavailable_denied': 'No read permission (session/ticket expired)',
  'askUser.attUnavailable_network': 'Network unreachable — retry later',
  'askUser.attUnavailable_unsupported': 'Preview not supported for this type',
  'askUser.attCanDownload': 'download available',
  'askUser.attRetryDownload': 'Retry download',
  'askUser.attDownloadFailed': 'Download failed',
  'askUser.attFoldTotal': '{n} total',
    'askUser.pendingTitle': 'Pending questions',
  // held-receipt 投递可靠性批（2026-10-21 fix 3）：「N 条回执待投递」徽标词条。
  // 补投静默批（2026-10-29）：词条去机制名——"held by the sub-agent barrier"
  // （引擎内部机制词）改平实表述；作者可见面不出现 barrier/force-drain 字样。
  'heldReceipts.title': 'Delivery receipts pending injection',
  // 'heldReceipts.held' (barrier-hold process state) retired 2026-10-29 (author
  // ruling: process self-heal states render nothing; the capsule surfaces the
  // terminal unread side only) — seal: UserFaceProcessStateSealSpec.
  'heldReceipts.unread': '{n} undelivered (retry exhausted)',

  'askUser.sourceClosed': 'Source closed (node cancelled)',
  // permcard batch (2026-12-01, #3619): permission-wait timeout/withdraw terminal
  // note (hub CloseRequest → askUserClosed{reason:"caller-withdrew"}), shared by
  // the frontend timeout reconciliation (snapshot sweep / click fallback / history
  // annotation) — the card explicitly says NOT executed.
  'askUser.timeoutClosed': 'Timed out and closed — not executed',
  // answer-queue batch (author 2026-12-12 item ③): an answer given inside the WS
  // reconnect window is never dropped — the frame enters the bounded resend queue
  // and the card says so explicitly until the connection is back.
  'askUser.answerQueued': 'Answer saved — it will be sent automatically when the connection returns',
  // permission-card-timeout batch (2026-12-02): card stays clickable on timeout;
  // only show a late-reply hint without invalidating buttons.
  'askUser.timeoutLateReplyHint': 'Wait timed out — you can still reply and your answer will be delivered late',
  // Restart-orphan reconcile batch (2026-10-22): boot-sweep expiry terminal
  // state (PendingAskLedger.bootReconcile → askUserClosed{reason:"expired-orphan"}).
  'askUser.expiredOrphan': 'Question expired (engine restart, asker gone)',
  // AskUser double-card batch (chain-askuserdup plan A①): explicit label for a
  // history question row with NO recorded answer (it used to be painted as
  // answered — a fake `-> ` line). An explicitly labelled dead card beats
  // silently claiming it was answered.
  'askUser.historyUnanswered': 'No recorded answer in history (pending)',
  // Multi AskUser concurrency batch (#250)
  'askUser.turnInterrupted': 'Turn interrupted (question void)',
  // askucancel bit2 (2026-10-08): user-cancel terminal state (card button /
  // REST / WS / channel cancel entries all funnel into hub CancelRequest →
  // askUserClosed{reason:"user-cancelled"} broadcast + `__cancelled__` history row).
  'askUser.cancelled': 'Cancelled (no longer awaiting an answer)',
  // ask-badge-fix batch 2026-10-25: hub complete() now broadcasts the close
  // frame on every answer (askUserClosed{reason:"answered"}) — the terminal
  // card note on tabs/devices that did not answer it themselves.
  'askUser.answeredElsewhere': 'Answered elsewhere (this view did not answer; closed automatically)',
  'askUser.cancelFailed': 'Cancel did not take effect ({state}); the question may already be resolved',
  'askUser.nextPending': 'Next pending ({n})',
  'askUser.cardPending': 'The question card is not loaded on this page yet — it is still pending and can be answered once the connection settles',
  'askUser.pendingSyncFailed': 'Pending-question sync failed — the list may be incomplete',
  'askUser.canvasAmbiguous': 'Several questions are pending — answer on the specific card',
  'askUser.rejectShape': 'Answer shape does not match this question type — the card is still open, please answer again',
  // permcard batch (2026-12-01, #3619): the old copy ("card is still open, please
  // answer again") misleads on a timed-out/closed request — re-answering never works.
  'askUser.rejectUnknown': 'That request was closed or timed out and was NOT executed — wait for the requester to ask again; do not re-answer',
  'askUser.rejectNoMatch': 'No matching pending question — please answer again',
  'askUser.rejectGeneric': 'Answer not accepted — please answer again',
  // Overflow → todo batch (author order 2026-11-18, round 2): a pending question
  // past the loaded conversation page becomes a CONCRETE todo entry (the entry
  // itself is the carrier); the question card lives inside that row and answers
  // there. Both answer sites share one state and one resolution point.
  'askUser.cancelledElsewhere': 'This question was cancelled',
  // askuser-secret batch (2026-10-08): secret-question face (showOptions secret
  // branch) + the plain-text-reflux rejection toast (hub reason
  // "secret-slot-mismatch", spec §5.1).
  'askUser.secretPlaceholder': 'Enter the key / verification code (masked)',
  'askUser.secretShow': 'Show',
  'askUser.secretHide': 'Hide',
  'askUser.secretHint': 'The value is stored in the local secrets store (owner-only); the agent receives a stored pointer only — never the value.',
  'askUser.secretEphemeralHint': 'One-time code mode: the first read consumes it (valid 10 minutes); the agent receives a stored pointer only.',
  'askUser.secretStoredLine': 'securely stored (receipt injected into the session)',
  'askUser.rejectSecret': 'A secret question received a plain-text answer (this page predates secure input) — the value was discarded unstored; refresh this page and re-enter it on the card',
  // askuser-dragdrop impl batch (2026-10-19, #551): card-scoped reply attachments
  // (open questions only — choice/secret/terminal cards get NO entry at all,
  // author corrections ①②; ≤9 files / 100MB each).
  'askUser.replyAttachTitle': 'Reply attachments (optional)',
  'askUser.attachEmpty': 'Drop files or images, paste with Ctrl/⌘+V, or click to choose',
  'askUser.attachUploadingLabel': 'Uploading…',
  'askUser.attachRetry': 'Retry',
  'askUser.attachUploadFailed': 'Failed',
  'askUser.attachCardClosed': 'Question closed',
  'askUser.attachNotAllowed': 'Attachments not allowed',
  'askUser.attachLimitReached': 'Attachment limit reached',
  'askUser.attachFileTooLarge': 'File too large',
  'askUser.attachBusy': 'Upload busy; retry',
  'askUser.attachServerError': 'Server could not save',
  'askUser.attachAuthRequired': 'Sign-in required',
  'askUser.attachUploadFailedToast': '{name} failed to upload — retry or remove',
  'askUser.attachTooMany': 'At most {n} files per question',
  'askUser.attachTooLarge': '{name} exceeds the 100MB per-file limit',
  'askUser.attachDuplicate': '{name} is already attached',
  'askUser.attachSendBlocked': 'Some attachments are not uploaded yet — retry or remove them before sending',
  'askUser.attachAnswerCount': '({n} file(s) attached)',
  'askUser.attachCountBadge': 'Answered · {n} file(s)',
  'askUser.removeAttachment': 'Remove attachment {name}',
  'chat.waitingQuestion': 'Waiting for question...',
  'chat.askLabel': 'Ask',
  'chat.skillLabel': 'skill: {skill}',
  'human.details': 'Details',
  'mermaid.renderFailed': 'Diagram failed to render',
  // rich-render batch (2026-11-05): shared failure states for diagram / svg /
  // math fences.
  'fence.renderFailed': 'Diagram failed to render',
  'fence.showSource': 'Show source',
  'fence.hideSource': 'Hide source',
  'fence.sanitized': 'Removed {n} unsafe item(s)',
  'fence.svgParseFailed': 'SVG syntax error',
  'fence.svgRootRequired': 'Root element is not svg',
  'fence.svgNothingLeft': 'Nothing drawable left',
  'fence.mathFailed': 'Formula failed to render',
  'fence.openViewer': 'Open full size',
  'chat.copied': 'Copied!',
  'chat.copy': 'Copy',
  'chat.codeWrap': 'Wrap',
  'chat.codeLineNumbers': 'Line numbers',
  'chat.codePlaintext': 'Plain text',
  'chat.codeOverlong': 'Not highlighted (too long)',
  'chat.copyFailed': 'Copy failed',
  'chat.noMoreMessages': '— No more messages —',
  'chat.historyLostBefore': 'Earlier {n} messages can no longer be recovered',
  'chat.historyLostUnknown': 'Earlier messages can no longer be recovered (count unknown)',
  'chat.historyFromArchive': 'From history archive below',
  'chat.historyRetentionTop': '— Retention window top · Earlier messages require the archive interface —',
  'chat.loading': 'Loading...',
  'chat.historyLoadFailed': 'Load failed',
  'chat.thinking.now': 'Thinking',
  'chat.thinkingLabel': 'Thinking',
  'chat.thinkingInProgress': 'Thinking…',
  'chat.turnSummaryTools': '{n} tool calls',
  'chat.turnSummaryToolsOne': '1 tool call',
  // 'chat.turnHeaderThinking' ('thought for {d}') removed with the 2026-10-31
  // attribution-line slimming batch — author ruling: no thinking duration on
  // the summary line (tool count stays).
  'chat.turnHeaderFiles': '{n} files',
  // Work-line (stream-ux §二.1.1/§二.1.4): the completed badge of the running
  // turn's single-line indicator. The expand surface stays `.turn-header`
  // (existing expand face unchanged) — the hint only points at it.
  'chat.compacting': 'Compacting context...',
  'chat.compactElapsed': ' · took {seconds}s',
  'chat.compacted': 'Context compacted: {before} → {after} messages{detail}',
  'chat.compactFailed': 'Context compaction failed (attempt {attempt}/{maxAttempts})',
  'chat.configUpdateFailed': 'Config update failed',
  // #5431 提交 F：empty-turn notice localized client-side (engine maxTokens frame carries code; English message fallback).
  'chat.emptyTurnNotice': 'The model ended this turn without any visible reply (no text and no tool call).',

  // === Thinking phrases (cosmic theme, light and casual) ===
  'think.0': 'Counted some stars for {d}',
  'think.1': 'Lost in the galaxy for {d}, didn\'t even notice',
  'think.2': 'Looked up at the cosmos, {d} just slipped away',
  'think.3': 'Zoned out into deep space for {d}',
  'think.4': 'Caught in a shower of stars for {d}',
  'think.5': 'Walked along the galaxy to its hum, for {d}',
  'think.6': 'Wandered from star to star, strolled for {d}',
  'think.7': 'Wrote a poem in the galaxy, took {d}',
  'think.8': 'Drifted aimlessly for {d}',
  'think.9': 'Dangled my legs off a nebula for {d}',
  'think.10': 'A wish bottle caught a light beam, drifted for {d}',
  'think.11': 'Got a ticket to the stars, took {d} to arrive',
  'think.12': 'Spun a few rounds with a star, for {d}',
  'think.13': 'Grabbed a handful of stars, {d} passed without noticing',
  'think.14': 'Wandered around the nebula, took {d} to find the way',
  'think.15': 'The galaxy hung overhead, stared at it for {d}',
  'think.16': 'Chased the light for {d}, forgot to look back',
  'think.17': 'A comet streaked across the sky, {d} and it was gone',
  'think.18': 'Rode a stellar wind past the nebulas, flew for {d}',

  // === Ack phrases (zero <report>-block turns; ack-badge-pool batch, author order 2026-11-23) ===
  // Semantics = received / done / light acknowledgement; same cosmic imagery and
  // cadence as the think pool. Exactly one {d} placeholder each; count / length /
  // cross-locale parity are guarded by scripts/check-ack-phrases.mjs.

  // === Slash commands ===
  // (/clear //compact dropdown help removed with the commands, 2026-10-09; the
  // *Done strings stay — the compact-mode send path and persisted-queue replay
  // still translate them, as may pre-removal engine UI history)
  'slash.clearDone': 'Context cleared. LLM memory reset.',
  'slash.compactDone': 'Compaction triggered...',
  'slash.skillDefault': 'Run a skill',
  'slash.skillActivated': 'Using skill: {skill}',
  'slash.skillBadge': 'skill',
  'slash.deleteSkill': 'Delete skill',
  'slash.confirmDelete': 'Delete skill "{skill}"? This cannot be undone.',
  'slash.skillDeleted': 'Skill "{skill}" deleted',
  'slash.skillDeleteFailed': 'Failed to delete skill "{skill}": not a user-level skill',
  // Shield (the only UI entry for the mode) — per-mode tooltip + persistence
  // feedback after a switch (permshield F1).
  'bypass.toggle': 'Safety mode: click to cycle Confirm Edits / Auto Edits / Auto All (global mode, still in force after a restart)',
  'bypass.title.confirm-edits': 'Safety mode: Confirm edits (global mode, still in force after a restart)',
  'bypass.title.auto-edits': 'Safety mode: Auto edits (global mode, still in force after a restart)',
  'bypass.title.auto-all': 'Safety mode: Auto all (global mode, still in force after a restart)',
  'bypass.modeSetGlobal': 'Global permission mode switched to {mode}: still in force after a restart',

  // === Background tasks ===
  'bg.cancel': 'Cancel',
  'bg.cancelTip': 'Cancel this background task (the process is killed; not reversible)',
  'bg.cancelling': 'Cancelling...',
  'bg.running': 'Running',
  'bg.persistent': 'Service',
  'bg.stuck': 'No output for 10+ min',
  'bg.lines': '{count} lines',
  'bg.header': 'Background tasks · {count}',
  // #753 same-family aggregation (collapsed waiter-N family header).
  'bg.familyRunning': 'running ×{count}',
  'bg.familyDone': 'finished ×{count}',
  'bg.familyCount': 'family ×{count}',
  'bg.familyTitle': '{count} same-family background tasks — click to expand/collapse',
  // #753 rate-gate breaker toast (bgRateAlert frame).
  'bg.rateAlert': 'Background task rate limit: this session created {count} background tasks within the window — circuit breaker engaged for {cooldownSec}s (wait for existing tasks to notify on completion)',
  // #752 delegate popup "what is this session doing" strip.
  'externalOutput.title': 'Live output',
  'externalOutput.aria': 'External executor live output',
  'externalOutput.empty': 'Waiting for output…',
  'externalOutput.unavailable': 'Output unavailable (no buffer)',
  'externalOutput.lines': '{lines} lines',
  'externalOutput.readableLines': '{n} readable',
  'externalOutput.eventLines': '{n} events',
  'externalOutput.viewRaw': 'View raw',
  'externalOutput.viewReadable': 'Back to summary',
  'externalOutput.kindDenied': 'permission denied',
  'externalOutput.kindTool': 'tool',
  'externalOutput.kindResult': 'result',
  'externalOutput.kindNoise': 'noise',
  'bgws.aria': 'What this session is doing',
  'bgws.lastAction': 'Last action',
  'bgws.activityAgo': 'active {dur} ago',
  'bgws.thinking': 'thinking / executing…',
  'bgws.noData': 'no status data (snapshot not covering)',
  'bgws.noBgTasks': 'no background tasks for this session',
  'bgws.moreTasks': '{count} more background tasks (see the main window panel)',
  // Mobile bg-agent dialog simplification (2026-11-06): ⋯ details sheet meta labels.
  'bgagent.more': 'Task details',
  'bgagent.detail.source': 'Source',
  'bgagent.detail.created': 'Created',
  'bgagent.detail.worktree': 'Worktree',
  'bgagent.detail.plugins': 'Plugins',
  'bgagent.detail.noWorktree': 'In place (no worktree)',
  // #4703 (author ruling 2026-12-12 "changes while running are allowed, take
  // effect next turn"): running-session note in the bottom-bar menus + readable
  // labels for the ⤢ expand button (both keys were missing, so the tooltip
  // echoed the raw key).
  'bgagent.appliesNextTurn': 'Applies next turn',
  'bgagent.expand': 'Expand',
  'bgagent.restore': 'Restore',
  // 后台智能体对话窗口「信息头」批（2026-12-05）：缺字段一律 "Not provided"——不猜、
  // 不留空（与 zh-CN 逐键对位）。
  'aih.aria': 'Session info header',
  'aih.chip': 'Info',
  'aih.expand': 'Expand session info',
  'aih.collapse': 'Collapse session info',
  'aih.project': 'Project',
  'aih.name': 'Name',
  'aih.executor': 'Executor',
  'aih.task': 'Task',
  'aih.taskNo': 'Task no.',
  'aih.taskTitle': 'Title',
  'aih.briefShort': 'Text',
  'aih.briefGone': 'Task row cleared · brief unreachable',
  'aih.mounted': 'Mounted',
  'aih.noPlugins': 'No plugins mounted in this session',
  'aih.pluginsOff': 'Not provided (dynamic loading is off)',
  'aih.pluginsFail': 'Not provided (query failed)',
  'aih.loading': 'Loading…',
  'aih.artifacts': 'Artifacts',
  'aih.branch': 'Branch',
  'aih.cwd': 'Directory',
  'aih.completedAt': 'Completed',
  'aih.status': 'Status',
  'aih.current': 'Reading',
  'aih.statusAt': 'Reading at',
  'aih.source': 'Reading source',
  'aih.archived': 'Window',
  'aih.yes': 'history',
  'aih.error': 'Failure',
  'aih.notProvided': 'Not provided',
  'aih.unavailable': 'Unreadable right now',
  'aih.noRecord': 'No delegate record',
  'bg.sectionAgents': 'Sub-agents',
  // Resident-process section (unify batch 2026-12-21, author: resident processes
  // must start with Stand): section label + row status words + log modal; single
  // entry = the background panel.
  'bg.sectionDaemons': 'Resident Processes',
  'bg.daemon.running': 'Running',
  'bg.daemon.starting': 'Starting',
  'bg.daemon.stopped': 'Stopped',
  'bg.daemon.crashed': 'Crashed',
  'bg.daemon.autoStart': 'Auto-start',
  'bg.daemon.autoOn': 'on',
  'bg.daemon.autoOff': 'off',
  'bg.daemon.lastOutput': 'Last output',
  'bg.daemon.log': 'Logs',
  'bg.daemon.logTitle': 'Process log',
  'bg.daemon.logClose': 'Close log',
  'bg.daemon.noOutput': 'No output yet',
  'bg.empty': 'No background tasks running',
  'bg.emptyMerged': 'No background agents or tasks',
  // 设备同级批（作者令 2026-11-01「本地/远程这组徽标整对退役」）：bg.kind.local /
  // bg.kind.remote 两键随徽标整对删除——跑在哪由设备名 chip 承载（bg.runsOn）。
  'bg.openedBy': 'Started by {origin}',
  'bg.runsOn': 'Runs on {origin}',
  // P0 面板投影批（设计稿 20261030_background-task-lifecycle §3.4）：后台任务
  // 健康轨三色词表（healthy/suspect/escalated）——行内健康色点 tooltip。
  'bg.health.healthy': 'healthy',
  'bg.health.suspect': 'suspect — no recent progress',
  'bg.health.escalated': 'escalated — needs attention',
  // Ledger #929 (cross-device sub-agent transparency): remote projected-row badges.
  'subagents.deviceOffline': 'Device offline',
  // Retained terminal rows + output detail card (2026-09-09 output viewing)
  'bg.completed': 'Completed',
  'bg.failed': 'Failed',
  'bg.cancelled': 'Cancelled',
  'bg.detail.aria': 'Background task output',
  'bg.detail.empty': 'No output yet',
  // #753: running-with-no-output liveness note (waiters/pollers legitimately stay silent).
  'bg.detail.waitingLive': 'Running · no output yet — waiting-style tasks (pollers/listeners) may stay silent on stdout; the process is alive',
  'bg.detail.uptime': 'up {dur}',
  // Output-viewer completion batch (author 2026-10-25 "can't see remote tasks"):
  // remote tasks no longer get a "not supported" placeholder — the tail of the
  // peer-side log is polled via the device channel; unavailable states carry a
  // real reason.
  'bg.detail.remotePulling': 'Pulling output tail from {device}…',
  'bg.detail.remoteNoPath': 'Remote output unavailable: no output redirect detected in the command (needs something like `> run.log 2>&1`)',
  'bg.detail.remoteNoExecutor': 'Remote output unavailable: device network (NebLink) is not enabled',
  'bg.detail.remoteUnavailable': 'Remote output temporarily unavailable: {reason} (retrying…)',
  'bg.detail.remoteLost': 'Remote task output is no longer available (task ended without retained output)',
  'bg.detail.remoteOffline': 'Failed to pull remote output (device may be offline) — close and retry',
  'bg.detail.notFound': 'Task output is no longer available (task ended and was cleaned up)',
  'bg.detail.truncated': 'Large output — showing the tail only',
  'bg.detail.meta': '{lines} lines · {bytes}',
  'bg.detail.exit': 'exit {code}',
  'bg.detail.failedHint': 'Failed: {error}',
  'bg.detail.cancelHint': 'Cancelled: {error}',
  'bg.detail.readError': 'Failed to load output (network error or no response) — close and retry',
  'bg.detail.stopped': 'Output polling stopped (task did not finish for a long time)',

  // === Time ===
  'time.yesterday': 'Yesterday',
  // tooltip / aria-label of the 12/24-hour toggle hot zone (all three faces).
  'time.toggleFormat': 'Click to switch 12/24-hour clock',
  // Day-layered chat footer labels (footer-time batch 2026-10-06): today stays
  // a bare clock (formatHm); older messages gain a date layer, bucketed on
  // LOCAL calendar days — yesterday / this week (Monday start) / older /
  // cross-year. Weekday names are full-form; the {date} payload in
  // time.footerDate comes from Intl in the active locale (Oct 4 / Oct 4, 2025).
  'time.footerYesterday': 'Yesterday {time}',
  'time.footerWeekday': '{weekday} {time}',
  'time.footerDate': '{date} {time}',
  // Weekday bucket of the conversation window's once-per-day centered date
  // line (formatFooterDay — same bucket ladder as the footer labels, time half
  // removed). {weekday} = time.weekday.*; yesterday / date buckets reuse
  // time.yesterday and Intl respectively.
  'time.dayWeekday': '{weekday}',
  'time.weekday.sun': 'Sunday',
  'time.weekday.mon': 'Monday',
  'time.weekday.tue': 'Tuesday',
  'time.weekday.wed': 'Wednesday',
  'time.weekday.thu': 'Thursday',
  'time.weekday.fri': 'Friday',
  'time.weekday.sat': 'Saturday',

  // === Task list ===
  // Task panel = pure Flow Map node view (2026-09-05 10:54 ruling): the old
  // task area is retired; sectionProgress/pendingShort/globalSource keys
  // removed with their retired paths. Node-view keys kept (justNow had no
  // references left — removed with the dead-key sweep, 2026-12-17).
  // progressEmpty: empty-state fallback key (builder kept, not wired into
  // the main path — the panel collapses when there are no nodes)
  'task.statsProgress': '{progress} tasks',
  'task.inProgressShort': 'In progress',
  'task.nodePending': 'Pending',
  'task.nodeBlocked': 'Blocked',
  // Restart reconciliation batch 2026-10-22: interrupted-state trio (gray-state
  // word / inline badge / fold relation word).
  'task.nodeInterrupted': 'Interrupted',
  // === Delegate faces (#1228 换源接线批 · §16 七键 §16-passed verbatim, zh/en paired) ===
  // 🔴 Values are author-approved verbatim (§16 verdict #1228 两裁①) — no rewording.
  // Key names follow the delegate.* family (delegateChainStub/task-delegate namespace).
  // ① ready-to-merge status word (delegate row status column; recorded
  //    verdict value on legacy data)
  'delegate.readyToMerge': 'Ready to merge',
  // Manual-recovery batch (author order 2026-11-06 20:36): the two invalid
  // states + restore actions (sub-agent panel).
  'delegate.pendingRecovery': 'Restart-interrupted · pending recovery',
  'delegate.restore': 'Restore',
  'delegate.restoreAll': 'Restore all',
  'delegate.restoreDone': 'Restored {count} session(s)',
  'delegate.restoreFailed': 'Restore failed: {error}',
  // frozen-auto-wake batch (2026-12-01): "Wake all (model unavailable)" family —
  // WS delegateWakeAll (backend FrozenAutoWake.wakeAllNow: every model-unavailable
  // frozen session enters the same staggered queue, one wake per 2s); batch
  // receipt = delegateWakeAllResult{ok,queued,message}.
  'delegate.wakeAllModelUnavailable': 'Wake all (model unavailable)',
  'delegate.wakeAllQueued': 'Queued {count} session(s) (model unavailable); waking one every 2 seconds',
  'delegate.wakeAllNone': 'Nothing to wake (no model-unavailable frozen rows)',
  'delegate.modelFollowSlot': 'Follow class (default)',
  'delegate.externalModelFuture': 'Model for future dispatches with this executor (not this session)',
  'delegate.externalModelUnsupported': 'This CLI does not provide a headless model parameter',
  'delegate.externalModelDefault': 'Leave empty for CLI default',
  'delegate.externalModelSaved': 'Saved',
  'delegate.externalModelError': 'Could not load or save model setting',

  // === Chain view (chain-view compact v2 batch, 2026-10-01 · front-end face,
  //     §16 draft key table) ===
  // Five badge states (§II.1.3) + three hover labels + cancel dialog + ungrouped.
  // 🔴 Final wording is extracted by the verify node and presented to the author
  //    (this node only drafts against the mockup wording).
  // §16-pending wording (author to review verbatim before it takes effect)
  // Generic "Remove" accessible name (visup-b batch: the main window's attachment ❌
  // — the icon-only ❌ carries no text, so it must have an accessible name; kept
  // separate from `ref.remove`, which is the semantic "Remove reference").
  'common.remove': 'Remove',
  // Re-login action for the expired state (2026-12-06 report batch).
  'common.relogin': 'Log in again',
  'ref.cardAria': 'Reference',
  'ref.collapse': 'Collapse',
  'ref.remove': 'Remove reference',
  'ref.typeTask': 'Task',
  'ref.typeElement': 'Page element',
  'ref.typeFriendMessage': 'Friend message',
  'forwardPicker.title': 'Select Chat',
  'forwardPicker.cancel': 'Cancel',
  'forwardPicker.searchPlaceholder': 'Search',
  'forwardPicker.empty': 'No matching chats',
  'forwardPicker.groupRecent': 'Recent Chats',
  'forwardPicker.groupBot': 'Bots',
  'forwardPicker.groupFriend': 'Friends',
  'forwardPicker.groupGroup': 'Groups',
  'forwardPicker.groupDevice': 'Devices',
  'forwardPicker.confirmTitle': 'Send to',
  'forwardPicker.notePlaceholder': 'Add a note (optional)',
  'forwardPicker.send': 'Send',
  'forwardPicker.sending': 'Sending...',
  'forwardPicker.defaultBotPrompt': 'Please check this forwarded message',
  'forwardPicker.sentSuccess': 'Forwarded to {name}',
  'forwardPicker.sentFailed': 'Forward failed: {error}',
  'forwardPicker.jumpToTarget': 'Open Chat',
  'forwardPicker.kindBot': 'Bot',
  'forwardPicker.kindMainBot': 'Main bot',
  'forwardPicker.kindTemp': 'Temp Chat',
  'forwardPicker.kindFriend': 'Friend',
  'forwardPicker.kindGroup': 'Group',
  'forwardPicker.kindDevice': 'Device',
  'forwardPicker.forwardedFrom': 'Forwarded from {name}',
  'forwardPicker.attachmentImage': '[Image]',
  'forwardPicker.attachmentFile': '[File] {name}',
  // forward-generalize batch 1: multi-message payload / mode switch (merge = batch 2)
  'forwardPicker.modeEach': 'One by one',
  'forwardPicker.modeMerge': 'Merge',
  'forwardPicker.modeLabel': 'Forward mode',
  'forwardPicker.multiCount': 'Forward {n} messages',
  'forwardPicker.sentSuccessMulti': 'Forwarded {n} messages to {name}',
  'forwardPicker.errorEmptyPayload': 'Nothing to forward',
  'forwardPicker.errorMissingTarget': 'Target chat unavailable',
  'forwardPicker.errorMergePending': 'Merged forwarding opens in the next batch',
  'forwardPicker.errorGeneric': 'Forward failed',
  'ref.fromFriend': 'From {name}',
  'ref.selectElement': 'Select element',
  'ref.exitSelect': 'Exit selection',
  'explorer.reference': 'Reference',
  'canvas.referenceCurrent': 'Reference current page/selection',
  // Canvas overhaul batch (2026-10-31: full Chinese UI + header redesign) —
  // previously hardcoded English chrome strings, now keyed.
  'canvas.viewSource': 'View source',
  'canvas.viewRendered': 'View rendered',
  'canvas.zoomIn': 'Zoom in',
  'canvas.zoomFit': 'Fit to view',
  'canvas.pan': 'Pan (or hold Space)',
  'canvas.a11yZoomLevel': 'Zoom %d%', // mobile gesture batch: mobile-layer image viewer aria-live zoom level (spec §2.8)
  'canvas.imgFailed': 'Failed',
  // canvas-video-player batch (2026-11-05): accessible names for the custom player
  // controls (aria-label/title only — the control strip carries no visible copy).
  'canvas.videoControls': 'Video controls',
  'canvas.videoPlay': 'Play',
  'canvas.videoPause': 'Pause',
  'canvas.videoMute': 'Mute',
  'canvas.videoUnmute': 'Unmute',
  'canvas.videoProgress': 'Progress',
  'canvas.videoVolume': 'Volume',
  'canvas.videoPip': 'Picture in picture',
  'canvas.videoFullscreen': 'Fullscreen',
  'canvas.videoExitFullscreen': 'Exit fullscreen',
  // image-in-doc batch (author report 2026-11-05 "the document only shows paths"):
  // a missing image gets an explicit placeholder (reason + original path).
  'canvas.imgFailTitle': 'Image failed to load',
  'canvas.imgFailMissing': 'File not found (HTTP {status})',
  'canvas.imgFailDenied': 'No read access — ticket rejected (HTTP {status})',
  // 401/403 split (author ruling 2026-11-19): 401 = no ticket was ever obtained;
  // 403 = a ticket was presented and rejected (X-Nf-Reason).
  'canvas.imgFailNoCredential': 'No read credential obtained (HTTP {status})',
  'canvas.imgFailBusy': 'Service busy (HTTP {status})',
  'canvas.imgFailBadPath': 'Invalid path (HTTP {status})',
  'canvas.imgFailUnsupported': 'This type is not served as image bytes (HTTP {status})',
  // md-embed-image-load batch 2026-12-20: status 0 means NO HTTP status was ever
  // obtained (network-level failure — tunnel blip / interrupted transfer / bad
  // local bytes), not "invalid path or no permission"; the old copy mis-blamed a
  // healthy path (author-verified: path and all four server legs healthy). The
  // same batch adds one bounded terminal self-heal (scheduleTerminalHeal).
  'canvas.imgFailUnreachable': 'Image transfer incomplete (network hiccup or partial data) — one retry is scheduled',
  'canvas.imgFailUnknown': 'Read failed (HTTP {status})',
  // ask-image-ticket batch (2026-11-24): placeholder reason when an answer has no
  // document context (selection Ask has no asked file) — explicit placeholder
  // instead of a guaranteed-404 page-relative request.
  'canvas.imgFailNoDoc': 'This answer has no document context; relative-path images cannot be resolved',
  // nf-ticket refetch batch (2026-12-20, ledger #5667): an engine-side file's
  // local pickup copy was TTL-swept and the device re-fetch did not succeed —
  // truthful semantics ("expired, needs re-fetch"), not "file missing" / upload
  // failure; retrying once the device is back online re-fetches via the pointer
  // note (endpoint refetch leg).
  'canvas.imgFailPickupExpired': 'Local copy expired and was swept; re-fetch from the source device did not succeed — retry once the device is online, or re-pick the file in the file browser',
  'chat.popMediaPickupExpired': 'Local copy expired and was swept; device re-fetch did not succeed — retry once the device is online, or re-pick the file in the file browser',
  'canvas.closeTab': 'Close tab',
  'chat.popFav.add': 'Favorite',
  'chat.popFav.remove': 'Unfavorite',
  'canvas.fav.add': 'Favorite document',
  'canvas.fav.remove': 'Remove from favorites',
  'canvas.fav.sectionTitle': 'Favorites',
  'canvas.fav.empty': 'No favorite documents yet. Use the favorite button at the top of the canvas to add one.',
  'canvas.fav.invalid': 'Unavailable',
  'canvas.fav.added': 'Added to favorites',
  'canvas.fav.removed': 'Removed from favorites',
  'canvas.fav.saveFailed': 'Could not save favorite. Please try again',
  'canvas.favPage.open': 'Open favorites',
  'canvas.favPage.title': 'Favorites',
  'canvas.favPage.search': 'Search favorites',
  'canvas.favPage.searchBtn': 'Search',
  'canvas.favPage.searchClose': 'Collapse search',
  'canvas.favPage.empty': 'No favorites yet. Tap the star at the top of a document to save it.',
  'canvas.favPage.noMatch': 'No matching favorites',
  'canvas.favPage.tab.note': 'Notes',
  'canvas.favPage.tab.media': 'Photos & videos',
  'canvas.favPage.tab.file': 'Files',
  'canvas.favPage.tab.link': 'Links',
  'canvas.favPage.kind.note': 'Note',
  'canvas.favPage.kind.media': 'Image',
  'canvas.favPage.kind.pdf': 'PDF',
  'canvas.favPage.kind.file': 'File',
  'canvas.fav.missing': '"{title}" no longer exists (it may have been removed) and cannot be opened.',
  'canvas.stackToggle': 'Stacked cards (wheel / vertical drag to switch · click front card to bring in · swipe away to close)',
  'canvas.projectFilter': 'Filter tabs by project',
  'canvas.projectFilterAll': 'All projects',
  'canvas.projectUnassigned': 'Unassigned',
  'canvas.projectFilterEmptyTitle': 'No tabs match the current project filter',
  'canvas.projectFilterReset': 'Show all projects',
  'canvas.projectFilterNoTabs': 'No open tabs',
  'canvas.noRef': 'This tab cannot be referenced',
  // canvas-reveal-in-finder (2026-11-19): label follows the ENGINE-reported platform
  // (finder / explorer / file-manager) plus the greyed-out reason when the file is gone.
  'canvas.revealInFinder': 'Show in Finder',
  'canvas.revealInExplorer': 'Show in Explorer',
  'canvas.revealInFileManager': 'Open in File Manager',
  'canvas.revealMissing': 'The file no longer exists',
  'canvas.revealNotAbsolute': 'The path is not absolute — cannot reveal it in the file manager',
  'canvas.revealRefused': 'This location cannot be revealed in the file manager',
  'canvas.revealFailed': 'Could not open the file manager',
  // pop-file-card-ctx batch (2026-12-01): Pop file-card context menu — copy path
  // + reveal on the owning device; the remote-leg failures are explicit (never silent).
  'chat.popCopyPath': 'Copy Path',
  'chat.popRevealOnDevice': 'View Source Location',
  'chat.popSaveSourceCopy': 'Save a Local Copy',
  'chat.popRevealPeerUnsupported': 'The peer engine is too old or does not support this — cannot reveal in its file manager',
  'chat.popRevealPeerUnreachable': 'Cannot reach the peer device',
  'chat.popRevealPeerFailed': 'The peer device could not open its file manager',
  // canvas-tab-reference (2026-11-18): explicit notice when the reference cannot
  // reach a composer (this leg used to fail silently).
  'canvas.refNoComposer': 'The reference did not reach the input box (the chat composer is not ready yet). Open the chat and tap Quote again.',
  'canvas.unreadableTitle': 'File unreadable',
  'canvas.unreadableHint': 'The file does not exist or was cleaned up; it cannot be read.',
  'canvas.unreadablePathHint': 'The path is invalid; it cannot be read.',
  'canvas.loadingFile': 'Opening…',
  'canvas.loadFailed': 'Failed to open',
  'canvas.retry': 'Retry',
  // fixclaim (2026-12-01): visible failure state after the seat claim's bounded
  // retries are exhausted (body-level pill; the retry button reuses canvas.retry).
  'canvas.persistSyncFailed': 'Tab archive sync failed',
  // Pop file-card optimistic-open batch (2026-11-18): the placeholder's failure
  // reason must be readable AND typed — offline / not found / credential-denied /
  // unsupported / timeout are no longer the same sentence, and never a blank page.
  'canvas.loadOffline': 'Network unavailable (offline) — cannot fetch the file.',
  // 2026-12-21 mobile deck.pptx batch (offline-mislabel regression): fetch TypeError
  // three-way split — only a truly offline browser says "offline"; mid-stream break
  // (nfStream marker) and connect failures get their own honest copy.
  'canvas.loadStreamLost': 'Transfer interrupted (connection dropped mid-transfer) — please retry.',
  'canvas.loadConnLost': 'Connection failed (could not reach the server) — please retry.',
  'canvas.loadDenied': 'Not allowed to read this file (credential denied).',
  // canvas-relay-recover batch 2026-12-02: wait label while the relay-gate silent
  // reseat umbrella is in flight — relay-plane failures must not read as credential denials.
  'canvas.loadRelayGateWait': 'Connection expired — reconnecting…',
  // canvas-relay-recover batch 2026-12-02: terminal copy when the relay-gate reseat
  // fails — an actionable hint (refresh re-walks the login leg), never "credential denied"
  // (no verdict ever happened for this shape).
  'canvas.loadRelayGate': 'Connection expired — please refresh the page',
  'canvas.loadNotFound': 'File not found or already removed.',
  'canvas.loadTimeout': 'Loading timed out — retry.',
  'canvas.loadCancelled': 'Cancelled.',
  'canvas.loadBusy': 'Server busy — try again shortly.',
  // canvas file-refresh batch (2026-10-25 author order): pane corner re-read button.
  // Retired by canvas-auto-refresh (2026-11-17 author order — hysteresis auto refresh,
  // 60s window); canvas.refresh key removed with the button, refreshDirty stays
  // (reused by the auto path's dirty guard).
  'canvas.refreshDirty': 'Unsaved changes — save or revert before refreshing.',
  // Dirty "has updates" hint (canvas-auto-refresh batch): lightweight non-resident
  // chip shown when the quiet window elapsed but the tab is dirty/in source mode.
  'canvas.updateHint': 'This file changed on disk (auto refresh deferred: unsaved edits here).',
  'canvas.updateNow': 'Refresh now',
  // B7 doc follow-up batch (2026-11-01): dirty-tab close confirm + external-change conflict bar
  'canvas.closeDirtyTitle': 'Close unsaved tab?',
  'canvas.closeDirtyMsg': '"{name}" has unsaved changes. Closing discards them.',
  'canvas.closeDirtyConfirm': 'Close and discard',
  'canvas.conflictDirty': 'This file changed on disk while you have unsaved edits here.',
  'canvas.conflictKeep': 'Keep mine',
  'canvas.conflictReload': 'Reload from disk',
  // B7-4 explorer tree search + sort (client-side; server order untouched)
  'explorer.searchPlaceholder': 'Search files…',
  'explorer.sortDefault': 'Default order',
  'explorer.sortNameAsc': 'Name ↑',
  'explorer.sortNameDesc': 'Name ↓',
  'explorer.sortMtime': 'Recently modified',
  'explorer.sortSize': 'Largest',
  'canvas.refreshFailed': 'Refresh failed: {error}',
  // Reader P0 stop-the-bleed batch (design 20261030_181655 §1.2/§2.1, acceptance A1-A12 i18n keys)
  'epub.prev': 'Previous page',
  'epub.next': 'Next page',
  'epub.menu.close': 'Close',
  'epub.theme.label': 'Theme',
  'epub.theme.paper': 'Paper',
  'epub.theme.light': 'Light',
  'epub.theme.dark': 'Dark',
  'epub.aa.fontSize': 'Font size',
  'epub.aa.lineHeight': 'Line height',
  'epub.aa.paraSpace': 'Paragraph spacing',
  'epub.aa.paraCompact': 'Compact',
  'epub.aa.paraStandard': 'Standard',
  'epub.aa.paraLoose': 'Loose',
  'epub.aa.fontFamily': 'Font family',
  'epub.aa.serif': 'Serif',
  'epub.aa.sans': 'Sans',
  'epub.resMissing': '{count} resource(s) missing',
  'epub.imgTooBig': 'Image over 8MB, not loaded',
  // Reader P1 unified chrome (design §2.2/§2.3/§4.1; copy assertions use i18n keys)
  'reader.toc': 'Contents',
  'reader.aria.aa': 'Reading settings',
  'reader.aria.toc': 'Table of contents',
  'reader.aria.more': 'More',
  'reader.aria.slider': 'Reading progress',
  'reader.mode': 'Page mode',
  'reader.mode.scroll': 'Scroll',
  'reader.mode.flip': 'Flip',
  'reader.jump': 'Go',
  'reader.jumpPct': 'Position %',
  'reader.refresh': 'Refresh',
  'reader.pos': '{title} · {pct}%',
  // Reader P3 batch (design §3.2/§4.2): mobi/azw3 degrade faces + annotation face
  'mobi.encrypted': 'This ebook is encrypted — the reader never decrypts. Download only.',
  'mobi.unsupported': 'This ebook uses an unsupported compression (HUFF/CDIC). Download only.',
  'mobi.tooBig': 'This ebook exceeds the decompression size gate. Download only.',
  'mobi.invalid': 'Not a parseable MOBI/AZW3 file.',
  'mobi.download': 'Download',
  'reader.anno.list': 'Notes',
  'reader.anno.note': 'Note',
  'reader.anno.del': 'Delete',
  'reader.anno.save': 'Save',
  'reader.anno.close': 'Close',
  'reader.anno.placeholder': 'Write a note…',
  'reader.anno.stale': 'Text changed',
  'reader.anno.yellow': 'Yellow',
  'reader.anno.green': 'Green',
  'reader.anno.blue': 'Blue',
  'reader.anno.pink': 'Pink',
  // cardwin-whitepage fix batch (2026-10-22): standalone card-window boot-face
  // failure copy (canvas.js cardWindowBootFace)
  'canvas.cardwinFailHint': 'Failed to load the card content — you can retry.',
  'canvas.cardwinAuthHint': 'Your session may have expired — retrying re-establishes it or shows the sign-in guide.',
  // cardwin content-only fix batch (2026-10-22 author ruling): only content
  // artifacts may open in a standalone window — functional panels never.
  'canvas.cardwinContentOnly': 'Only documents and files can open in a standalone window; panels are not supported.',
  'canvas.cardwinNoPath': 'This standalone link carries no content path — only documents and files can open independently.',

  // === Tool names (label first line) ===
  'tool.Read': 'Read',
  'tool.GenerateImage': 'Image gen',
  'tool.Edit': 'Edit',
  'tool.Write': 'Write',
  'tool.Bash': 'Bash',
  'tool.Grep': 'Grep',
  'tool.Glob': 'Glob',
  'tool.TaskCreate': 'TaskCreate',
  'tool.TaskUpdate': 'TaskUpdate',
  'tool.Card': 'Card',
  'tool.AskUser': 'AskUser',
  'tool.WebSearch': 'WebSearch',
  'tool.WebFetch': 'WebFetch',
  'tool.Curl': 'Curl',
  'tool.MCP': 'MCP',

  // === Tool result summaries ===
  'tool.result.lines': '{n} lines',
  'tool.result.linesOfOutput': '{n} lines of output',
  'tool.result.fileCreated': 'File created',
  'tool.result.fileUpdated': 'File updated',
  'tool.result.edited': 'Edited',
  'tool.result.created': 'Created',
  'tool.result.lineAdded': '{n} line{s} added',
  'tool.result.lineRemoved': '{n} line{s} removed',
  'tool.result.noOutput': 'No output',
  'tool.result.noMatches': 'No matches',
  'tool.result.noFilesFound': 'No files found',
  'tool.result.filesFound': '{n} files found',
  'tool.result.filesMatched': '{n} files matched',
  'tool.result.filesWithMatches': '{n} files with matches',
  'tool.result.matches': '{n} matches',
  'tool.result.linesFetched': '{n} lines fetched',
  'tool.result.timedOut': 'Timed out',
  'tool.result.blocked': 'Blocked',
  'tool.result.interactiveBlocked': 'Interactive blocked',
  'tool.result.background': 'Background',
  'tool.result.sandboxBypassed': 'Sandbox bypassed',
  'tool.result.autoBackground': 'Auto-background',
  'tool.result.taskCreated': 'Task #{id} created',
  'tool.result.ofLines': '{current} of {total} lines',

  // === Scheduled Tasks ===
  'task.probeRunFailed': 'Probe failed: {reason}',
  // 新建抽屉（todo-fullbleed 批 2026-11-05：手机页面态新建入口改底部抽屉）
  // schedule-todo-unify 2026-11-06: name + description split (content line 1 = name).
  // Cognition phase-2 batch 3 check-in: todo group label / check-in / cancel / miss suggestion
  'task.repeatHourly': 'Hourly',
  'task.repeatDaily': 'Daily',
  'task.repeatWeekly': 'Weekly',
  // schedcard batch (2026-10-29): dedicated schedule card (chat stream) copy
  'task.cardChip': 'Scheduled Task',
  'task.cardScheduledAt': 'Scheduled {time}',

  // === To-dos (todo-split batch 2026-10-30: to-dos get their own sidebar panel) ===
  // AskUserQuestion mirror rows (engine AskTodoBridge product): click jumps back
  // to the question card; answering retires the mirror (Ask→todo→answer→write-off).
  // Todo-inbox redesign batch (2026-10-31 author order): user-facing inbox —
  // message-list entry row + Reminders-style page (groups: overdue floats top /
  // decisions / approvals / planned).
  // Separation discipline (2026-11-22): AskUser-converted immediate questions (ask-
  // mirrors) are grouped apart from agent-raised suggestions / planned to-dos.
  'todo.grpAskConverted': 'Asked · Awaiting',
  'todo.grpPlan': 'Suggested · Planned',
  // Permission / McpPermission mirror rows (engine AskTodoBridge perm- product):
  // click jumps back to the approval card; the card's terminal state retires it.
  // Added order (2026-10-31 23:14): project dimension (grouping/filter) + full
  // CRUD on the user face.
  // Task-mode badge batch (2026-10-30 author order "show dispatch execution mode"):
  // delegate/node tasks carry their execution-mode badge — kernel vs dispatcher.
  // Task mode badge batch (2026-10-30) + term-unification batch (2026-11-06):
  // the mode chip word no longer comes from a locale key — task.mode.kernel /
  // task.mode.dispatcher are deleted; single source = js/termWords.js
  // (kernel / dispatcher verbatim, same string in every language face).
  // Visual classes still keyed on the data value (.bg-mode-kernel / -dispatcher).
  // Base-drift state slot (`[base-moved]` noise-reduction batch 2026-11-05): how many
  // times the base branch advanced since this task was dispatched — a STATE FACT only
  // ("base moved" belongs on the panel, not in the message stream). No mechanism talk.
  'bg.modeTitle': 'Execution mode: {mode}',

  // NebLink
  'neblink.thisDevice': 'This device',
  'neblink.unknownDevice': 'Unnamed device',
  // `neblink.noPeersHint` 已删（① 八点返工 2026-09-15）：它只在**设置账号段的设备
  // 列表**里作为「无 peer」提示渲染，设备列表已移出设置 ⇒ 死键同批删除。
  'neblink.online': 'Online',
  'neblink.offline': 'Offline',
  'neblink.reachDirect': 'Direct P2P connection established',
  'neblink.reachRelay': 'Reachable via server relay',
  'neblink.reachServerOnly': 'Online — no direct data path',
  // Account-card keys (neblink.loggedOutHint / statusDegraded / signedOutElsewhere
  // (+Hint) / pairing / loggedInAs / settings.account) were removed with the account
  // card (2026-11-18 author ruling): zero references repo-wide (grep-verified).
  'neblink.deviceDescHint': 'Visible to agents — they use this description to automatically pick the right device for a task',
  'neblink.save': 'Save',
  'neblink.stable': 'Stable',
  'neblink.beta': 'Beta',
  'neblink.cancel': 'Cancel',
  // The three remote-update state strings (neblink.updating / neblink.restarting /
  // neblink.updateTimeout) were removed with item 5 (2026-11-02: "drop the device
  // update inside contacts — updates are unified on the website now"): their only
  // consumer was the contacts device row's inline echo, and after that face retired
  // they had zero references repo-wide (grep-verified).
  // `neblink.update` is also gone: its only consumer was the settings device area
  // per row (fleet batch 2026-11-01), retired with the account card (2026-11-18).

  // ── Fleet-wide unified update (fleet batch 2026-11-01: "one click brings every
  //    device to the same version, with a status card guiding the whole way") ──
  // Frames carry keys only (stageKey / failureKey / statusKey / capabilityKey);
  // every display string lives here.
  'fleet.title': 'Update all devices',
  'fleet.subtitle': 'This device v{current} → target v{target} · stages: {stages}',
  'fleet.stages': 'prepare → download → verify → switch → restart → self-check → done',
  // Self-explaining batch (2026-11-04, rule 8, same family as the rule's counter-example 2):
  // "please wait" / "this console is unavailable … resumes automatically" taught waiting and
  // promised behaviour; what stays is the state fact (stage name + ETA).
  'fleet.blocking': 'Updating — current stage "{stage}", {eta}.',
  // Was "…waiting for it to come back (this page resumes automatically, no manual refresh
  // needed)" — behaviour teaching plus a parenthetical. Now a state fact.
  'fleet.reconnecting': 'This device is restarting — waiting to reconnect.',
  'fleet.eta': 'ETA 3–5 minutes',
  'fleet.empty': 'No devices to update right now.',
  'fleet.close': 'Close',
  'fleet.cancel': 'Stop',
  'fleet.retry': 'Retry failed',
  'fleet.startConfirm': 'Update everything',
  'fleet.thisDevice': 'this device',
  'fleet.online': 'online',
  'fleet.offline': 'offline',
  'fleet.versionUnknown': 'version unknown',
  'fleet.attempt': 'attempt {n}',
  'fleet.manualTitle': 'Needs a manual update (too old or not remotely updatable)',
  // `fleet.manualHow` removed (self-explaining batch 2026-11-04, rule 8 counter-example 1):
  // it was the "open the console on that device → Settings → …" walkthrough. Why this row
  // cannot be pushed is carried by the capability badge; the row keeps name + version.
  'fleet.pendingTitle': 'Waiting for the device to come online (pushed automatically)',
  'fleet.summary.counts': '{updated} updated, {failed} failed, {manual} need a manual update, {pending} waiting to come online',
  'fleet.summary.manual-required': 'Some devices need a manual update',
  'fleet.summary.out-of-sync': 'Versions are not unified yet (remotely updatable devices are listed)',
  'fleet.job.running': 'in progress',
  'fleet.job.completed': 'all done',
  'fleet.job.partial': 'partially succeeded',
  'fleet.job.cancelled': 'stopped',
  'fleet.stage.prepare': 'preparing',
  'fleet.stage.waiting-online': 'waiting for the device',
  'fleet.failure.download-failed': 'download failed',
  // Self-explaining batch (2026-11-04, rule 8): dropped the second clause ("update that
  // device manually …") — the capability badge already states it (duplicate explanation).
  // What stays is the failure closure: cause + next step, one sentence.
  'fleet.failure.download-failed.advice': 'Try "Retry failed" after the network recovers.',
  'fleet.failure.verify-failed': 'checksum/size check failed',
  'fleet.failure.verify-failed.advice': 'Retry once; if it still fails the package source is wrong.',
  'fleet.failure.switch-rolled-back': 'rolled back (the new version did not take hold)',
  'fleet.failure.switch-rolled-back.advice': 'It rolled back to a working version and keeps serving; read that device log, then update it manually.',
  'fleet.failure.healthcheck-failed': 'health check failed after restart',
  'fleet.failure.healthcheck-failed.advice': 'Read that device log; once understood, use "Retry failed".',
  'fleet.failure.device-lost': 'device unreachable',
  'fleet.failure.device-lost.advice': 'Make sure the device is powered on and online, then use "Retry failed".',
  'fleet.failure.device-refused': 'device refused the update',
  'fleet.failure.device-refused.advice': 'Handle the reason shown above; devices that are too old need a manual update.',
  'fleet.failure.unknown': 'unknown failure',
  'fleet.failure.unknown.advice': 'Retry once; if it fails again, read that device log.',
  'fleet.capability.self-reported': 'remotely updatable (self-reported)',
  'fleet.capability.version-threshold': 'remotely updatable (version OK)',
  'fleet.capability.version-too-old': 'manual update required (too old)',
  'fleet.capability.unknown': 'manual update required (unknown version)',
  'fleet.branch.push': 'push now',
  'fleet.branch.manual': 'manual',
  'fleet.branch.queued': 'push when online',

  // Read-only signed-in display key `neblink.loggedInAs` ("Signed in as: {name}") was
  // removed with the account card (2026-11-18 author ruling). The former switch/logout
  // key group (switchAccount/logout/loggingOut/useOtherAccount/currentTag) is removed
  // with the two buttons — sign-out and account switching live on the website portal.
  // Sign-out key (2026-11 "no way out" fix batch, author ruling "fix only the
  // sign-out"): shared by the settings account secondary key and the avatar
  // menu item. Account switching still lives on the website portal only.
  'neblink.logout': 'Sign out',

  // Dropbox
  'dropbox.tabChat': 'Chat',
  'dropbox.tabDesc': 'Description',
  'dropbox.attachFile': 'Choose file',
  'dropbox.inputPlaceholder': 'Type a message…',
  'dropbox.send': 'Send',
  'dropbox.transferring': 'Transferring…',
  'dropbox.delivered': 'Delivered',
  'dropbox.saved': 'Saved',
  'dropbox.completed': 'Completed',
  'dropbox.failed': 'Transfer failed',
  'dropbox.tooManyFiles': 'Too many attachments: {actual} selected, limit is {limit}',
  'dropbox.fileTooLarge': 'File too large{name}: actual {actual} ({actualBytes} bytes), limit is {limit}',
  'dropbox.notConnected': 'Not connected to the gateway — the file was not sent; please retry',
  // ⑩ message-area status row (the area is never blank): no local cache + request
  // in flight ⇒ loading; no cache and no in-flight request ⇒ empty.
  'dropbox.loadingMessages': 'Loading messages…',
  'dropbox.noMessages': 'No messages',

  // === Chat History Search ===
  // Two-character title ruling (author order 2026-11-06, verbatim 「不要有省略
  // 那就用搜索两个字吧」): the whole 「搜索聊天记录」-family wording retires —
  // the search page title and the opener tooltip are just 「搜索」/「Search」.
  'search.btnTitle': 'Search',
  'search.title': 'Search',
  'search.placeholder': 'Keyword…',
  'search.scopeCurrent': 'Current session',
  'search.scopeAll': 'All sessions',
  'search.scopeMain': 'Bot session',
  // === Messages/contacts expanding search (FAB unification + search batch, order 10-31 16:03) ===
  'mhsearch.aria': 'Search',
  'mhsearch.placeholder': 'Search chat history',
  'mhsearch.clear': 'Clear',
  'mhsearch.scopeAll': 'All',
  'mhsearch.scopeBot': 'Bot',
  'mhsearch.scopeFriend': 'Friends',
  'mhsearch.scopeDevice': 'Devices',
  'mhsearch.scopeGroup': 'Groups',
  'mhsearch.botIntroLabel': 'Bot Profile',
  'mhsearch.searching': 'Searching…',
  'mhsearch.resultCount': '{n} results',
  'mhsearch.descHits': 'Profile matches · {n} chats',
  'mhsearch.noResults': 'No matches',
  'mhsearch.noResultsHint': 'Try a different keyword or scope',
  'mhsearch.capNote': 'Up to 1000 messages per segment',
  'mhsearch.scanScope': 'Scanned {pages} pages',
  'mhsearch.scanPartial': 'Partial results: stopped on a match or scan limit',
  'mhsearch.scanFailed': 'Search partly failed or timed out; retry',
  'mhsearch.fullScan': 'Search all messages (may be slow)',
  'mhsearch.loadMore': 'Load more (this conversation)',
  'mhsearch.me': 'Me',
  'mhsearch.jumpFail': "Couldn't locate that message",
  'search.allTypes': 'All types',
  'search.allAgents': 'All agents',
  'search.anyTool': 'Any tool call',
  'search.go': 'Search',
  'search.hint': 'Enter a keyword, or pick tool/date filters',
  'search.searching': 'Searching…',
  'search.progress': 'Searching {done}/{total} sessions…',
  'search.results': '{n} results',
  'search.loadedOf': '{n}/{m} loaded',
  'search.loadMore': 'Load more ({n}/{m} loaded)',
  // Batch open of multi-selected files in the Canvas panel (chatsearch-batch-open)
  'search.openSelectedInCanvas': 'Open selected files ({n})',
  'search.selectFiles': 'Select files',
  'search.cancelSelection': 'Cancel selection',
  'search.jumpArchived': 'Archived before compaction — no in-place row in the replay window',
  'search.archivedBadge': 'Archived',
  'search.noResults': 'No matching messages',
  'search.noResultsSuggestion': 'Try a shorter keyword or clear the date/type filters',
  'search.noSession': 'No active session',
  'search.failed': 'Search failed',
  'search.timeout': 'Search timed out. Please retry.',
  'search.retry': 'Retry',
  'search.jumpFailed': 'Could not locate the message in the session',
  'search.typeUser': 'User',
  // Agent-produced (injected blue bubble) is its own class — author ruling
  // 2026-09-19 06:09 on search classification granularity.
  'search.typeAgent': 'Agent',
  'search.typeAi': 'AI',
  'search.typeTool': 'Tool',
  // v3.1 tabs + date anchor (spec §6.2)
  // v3.2 (#491 主题二 §6 candidate list): tabPop/tabImages removed,
  // tabMedia/tabLinks + source/group keys added — verbatim from PLAN §6.
  'search.tabAll': 'All',
  'search.tabMedia': 'Media',
  'search.tabFiles': 'Files',
  'search.tabLinks': 'Links',
  'search.tabDate': 'Date',
  // Chat bookmarks (chat-bookmarks batch 2026-12-23): panel tab + empty state +
  // inline rename/remove + footer button titles & toasts (one block; the footer
  // button and the panel share these keys).
  'search.tabBookmarks': 'Bookmarks',
  'search.bookmarksEmpty': 'No bookmarks yet · Use the bookmark icon on a message footer to add one',
  'search.bookmarksStatus': '{n} bookmarks',
  'search.bookmarkRename': 'Rename bookmark',
  'search.bookmarkRemove': 'Remove bookmark',
  'search.bookmarkUntitled': 'Bookmark',
  'chat.bookmark.add': 'Add bookmark',
  'chat.bookmark.remove': 'Remove bookmark',
  'chat.bookmark.added': 'Bookmark added',
  'chat.bookmark.removed': 'Bookmark removed',
  'chat.bookmark.saveFailed': 'Failed to save bookmark',
  'search.sourceAll': 'All sources',
  'search.sourceUser': 'User',
  'search.sourceAgent': 'Assistant',
  'search.groupThisWeek': 'This week',
  'search.timeToday': 'Today {time}',
  'search.groupMonth': 'Month {n}',
  'search.mediaPlaceholderImage': 'Image',
  'search.mediaPlaceholderVideo': 'Video',
  'search.locateMessage': 'View message',
  'search.emptyCategory': 'Nothing in this category yet',
  'search.datePickTitle': 'Pick a date',
  'search.dateClear': 'Clear date',
  'search.dateConfirm': 'OK',
  'search.dateCancel': 'Cancel',
  'search.toolDisabledHint': 'Tool filter not applicable in this tab',
  'search.dateDisabledInPop': 'Date anchor not applicable in Pop tab',
  // v2 (2026-09-11): inline card body in a result row + detached message window
  'search.cardUnavailable': 'Card content unavailable',
  'search.cardRenderFailed': 'Card failed to render',
  'search.cardLoadFailed': 'Card assets failed to load',

  // === Daemons (Heartbeat) ===
  // Resident-process unify batch (2026-12-21): old panel title / empty-state copy
  // retired with the dead #daemon-panel; action words reused by the background
  // panel section rows (daemons.js). Terminology per author: "resident process".
  'daemons.start': 'Start',
  'daemons.stop': 'Stop',
  'daemons.restart': 'Restart',
  'daemons.deleteTitle': 'Delete Resident Process',
  'daemons.deleteConfirm': 'Delete resident process "{name}"?',
  // daemonpanel Phase A — config panel (daemons.config* keys)
  'daemons.config': 'Configure',
  'daemons.configClose': 'Close',
  'daemons.configSave': 'Save',
  'daemons.configSaved': 'Saved',
  'daemons.configEnabled': 'Enabled',
  'daemons.configSecretHint': 'Leave "***" to keep the stored value; an empty field does not modify it.',
  // === Explorer (file tree multi-select) ===
  'explorer.selectedCount': '{count} selected',
  // B1-1: accessible name for the role="tree" container
  'explorer.delete': 'Delete',
  'explorer.deleteN': 'Delete {count} Selected Items',
  'explorer.deleteTitle': 'Delete Files',
  'explorer.deleteConfirmN': 'Delete these {count} items? This cannot be undone.',
  'explorer.deleteConfirmOne': 'Delete "{name}"? This cannot be undone.',
  'explorer.deleteResult': '{ok} deleted, {fail} failed: {path}: {error}',
  'explorer.moved': 'Moved {name}',
  'explorer.imported': 'Imported {count} item(s)',
  'explorer.conflictTitle': 'Replace',
  'explorer.conflictMsg': 'An item named "{name}" already exists in this location. Replace it?',
  'explorer.conflictKeepBoth': 'Keep Both',
  'explorer.conflictReplace': 'Replace',
  // filetree-batch A/B (2026-12-12): six basic operations + add files to project.
  'explorer.rename': 'Rename',
  'explorer.cut': 'Cut',
  'explorer.copy': 'Copy',
  'explorer.paste': 'Paste',
  'explorer.clipboardEmpty': 'Clipboard is empty',
  'explorer.copyPath': 'Copy Path',
  'explorer.copyRelPath': 'Copy Relative Path',
  'explorer.copyPathN': 'Copy Paths ({count})',
  'explorer.copyRelPathN': 'Copy Relative Paths ({count})',
  'explorer.referenceN': 'Reference {count} items',
  'explorer.copiedItems': 'Copied {count} items',
  'explorer.cutItems': 'Cut {count} items',
  'explorer.copyPathDone': 'Path copied',
  'explorer.copyRelPathDone': 'Relative path copied',
  'explorer.copyPathFailed': 'Failed to copy to clipboard',
  'explorer.renamed': 'Renamed to {name}',
  'explorer.pasted': 'Pasted {count} items into {dir}',
  'explorer.pasteFailed': '{name}: paste failed ({error})',
  'explorer.projectRoot': 'project root',
  'explorer.addToProject': 'Add Files to Project',
  'explorer.addToProjectAt': 'Add Files to Project (into: {dir})',
  'explorer.addHere': 'Add Files Here',
  'explorer.revealUnsupported': 'Revealing in the file manager is not supported on this platform',
  'explorer.importTooLarge': '{name}: exceeds the 20 MB limit ({size}) and was not added.',
  // Running flows indicator (2026-08-26 flow-complement-design §5.3)
  'flows.cancel': 'Cancel',
  // === Canvas save feedback ===
  'canvas.saved': 'Saved {name}',
  'canvas.saveFailed': 'Failed to save {name}: {error}',
  // === Text stream: save-cap visibility (author ruling ④, 2026-09-21) ===
  'canvas.saveTooLarge': '{name} is too large to save (over 10MB per WS frame) — the change is NOT saved',
  'canvas.saveTimeout': 'Save of {name} timed out — the change is NOT saved',
  'canvas.saveBlockedNotice': 'Too large to save (over 10MB): editing will not be persisted',
  // === Large code lite mode & notify escape guard (2026-12-11) ===
  'canvas.largeCodeLiteTitle': 'Large file opened in lite mode',
  'canvas.largeCodeFullBtn': 'Full mode',
  'canvas.escapeGuardNotice': 'Intercepted unrouted notice ({source} · {count})',
  // === Large text read-only streaming view (textstream batch, 2026-09-21) ===
  'canvas.largeTextReadOnly': 'Large file · read-only',
  'canvas.largeTextReadOnlyHint': 'Files over 8MB open in a read-only streaming view: only the visible window is fetched, so the whole file never enters the editor.',
  'canvas.largeTextLoading': 'Loading window…',
  'canvas.largeTextLines': '{count} lines',
  'canvas.largeTextDrift': 'File changed on disk — reloading',
  'canvas.largeTextRetry': 'Retry',
  'canvas.largeTextLoadFailed': 'Stream failed: {error}',
  'canvas.largeTextSearchPlaceholder': 'Search in file',
  'canvas.largeTextSearching': 'Searching…',
  'canvas.largeTextSearchHits': '{count} matches',
  'canvas.largeTextSearchTruncated': '{count} matches (result truncated — refine the query)',
  'canvas.largeTextPrevHit': 'Previous match',
  'canvas.largeTextNextHit': 'Next match',
  'canvas.largeTextGoToLine': 'Go to line',
  // === Wiki document graph (wiki-graph side-panel batch, 2026-10-21 author
  // order: canvas keeps the graph body + hover tooltip only; the LEFT COLUMN
  // hosts the control face = search + dir chips + detail card + broken list
  // + stats line) ===
  'wiki.remoteFetchFailed': 'Could not fetch the document from the remote device',
  'wiki.unresolved': 'Unresolved reference — no document with this name in any project vault',
  'wiki.backlinks': 'Backlinks',
  'termPreview.loading': 'Loading…',
  'termPreview.unavailable': 'Term temporarily unavailable',
  'termPreview.retry': 'Retry',
  'termPreview.close': 'Close',
  'termPreview.openSource': 'Open source',
  // Term citation batch 2 (hover bubble + back-to-source button)
  // Term index block (term-system-v2 term face batch 2026-11-05): the doc-foot
  // collapsible listing each cited term and the document it lives in.
  'wiki.termIndexCount': 'Term index ({n})',
  'wiki.backToSource': 'Back to source doc',
  'find.placeholder': 'Find in file',
  'find.previous': 'Previous match (Shift+Enter)',
  'find.next': 'Next match (Enter)',
  'find.close': 'Close (Esc)',
  'find.openInFile': 'Search in file (Ctrl/Cmd+F)',
  // === Canvas external file drop / paste (canvasdrop, 2026-09-11 author rulings R1–R7) ===
  'canvas.dropInserted': 'Inserted {ref}',
  'canvas.dropBatchInserted': 'Inserted {count} image references',
  'canvas.dropFailed': 'Insert failed: {error}',
  'canvas.dropUnsupported': 'Unsupported type: {name} (droppable images: {types})',
  'canvas.dropNotEditable': 'This is a preview / read-only view — switch to source view before dropping',
  'canvas.dropNoTarget': 'No editable file here — drop inside the file being edited',
  'canvas.dropTooLarge': '{name} exceeds the 20MB limit and was not written',
  'canvas.dropOutsideRoot': '{name} was not written: the file lives outside the workspace, so the image cannot land next to it. Move the file into the workspace, or reference the original file path instead.',
  'canvas.pasteInserted': 'Pasted and inserted {ref}',
  'canvas.pasteUnsupported': 'Unsupported type: {name} (pasted images: {types})',
  'canvas.pasteNotEditable': 'This is a preview / read-only view — switch to source view before pasting',
  'canvas.pasteNoTarget': 'No editable file here — open a file and focus the cursor first',
  'canvas.tabDropOpened': 'Opened {name}',
  // === Lightbox (image preview) ===
  'lightbox.ariaLabel': 'Image preview',
  'lightbox.close': 'Close preview',
  'lightbox.loading': 'Loading…',
  'lightbox.loadError': 'Failed to load image',
  'lightbox.loadOffline': 'Network unavailable (offline) — cannot load the image.',
  'lightbox.clickHint': 'Click to view the full-size image',
  'lightbox.viewOriginal': 'View original',
  'lightbox.viewOriginalSize': 'View original {size}',
  'lightbox.originalLoadingUnknown': 'Loading original…',
  'lightbox.originalLoaded': 'Original',
  'lightbox.originalRetry': 'View original · Retry',
  'lightbox.originalProgress': 'Loading original {pct}%',
  // Media viewer unified index batch (2026-12-18): locate message (P6) + social around window (P5).
  'lightbox.locateMessage': 'Locate message',
  'lightbox.more': 'More',
  'lightbox.favUnavailable': 'No local file for this media — cannot favorite',
  'lightbox.quoteUnavailable': 'Message is not in the current window — cannot quote',
  'media.locateNotFound': 'Message is not in local history',
  'media.locateFailed': 'Could not locate the message in the session',
  'media.archiveBanner': 'History archive · read-only excerpt · Back to conversation',
  'media.archiveLoading': 'Loading archive…',
  'media.archiveMissing': 'Message not found in the archive',
  'media.archiveError': 'Failed to load the archived message window',
  'media.archiveBack': 'Back to conversation',
  'media.archiveMockTarget': '(dev mock) Target message in the archived window',
  'media.archiveMockLine': 'Archived context message #{n}',
  'media.videoSize': 'Video {size}',
  'media.originalVideo': 'Original video {size}',
  'media.smoothStream': 'Smooth 720p',
  'media.originalQuality': 'Original {size}',
  // Mobile image gallery (mobile-image-lightbox batch 2026-11-17): the explicit
  // secondary entry keeping the P16 direct-open capability.
  // Diagram viewer (mermaid-viewer-stability batch 2026-11-06)
  'lightbox.diagramLabel': 'Diagram viewer',
  'lightbox.zoomFit': 'Fit to view',
  'lightbox.downloadSvg': 'Download SVG',
  'lightbox.downloadPng': 'Download PNG',
  'lightbox.downloadError': 'Could not download diagram',

  // === Usage dashboard (token consumption dashboard, spec §7.5) ===
  'usage.title': 'Usage Dashboard',
  'usage.activityEntry': 'Usage Dashboard',
  'usage.activityEntryHint': 'View token usage heatmap & cache hit rate',
  'usage.filterAll': 'All',
  'usage.stats.1d': '1 day',
  'usage.stats.1w': '1 week',
  'usage.stats.1m': '1 month',
  'usage.stats.3m': '3 months',
  'usage.statsRangeLabel': 'Stats range',
  'usage.heatDim': 'Heatmap dimension',
  'usage.heatDim.total': 'Total',
  'usage.heatDim.model': 'Model',
  'usage.heatDim.agent': 'Agent',
  'usage.heatDimLabel': '{dim} · {value}',
  'usage.curveTitle': '{date} hourly breakdown',
  'usage.curveEmpty': 'No data for this day',
  'usage.curvePeak': 'Peak {tokens} ({hour}:00)',
  'usage.curveBar': '{hour}:00, {tokens}, {calls} calls',
  'usage.drillOpen': 'Show daily breakdown',
  'usage.total': 'Total tokens',
  'usage.today': 'Today',
  'usage.weekTrend': 'Week-over-week',
  'usage.cacheHitRate': 'Cache hit rate',
  'usage.cacheHitRateHint': 'Target 96%+',
  'usage.cacheHitRateNoData': 'No cache data',
  'usage.noCacheReported': 'Provider does not report cache data',
  'usage.topAgent': 'Top agent',
  'usage.topModel': 'Top model',
  'usage.modelRow': '{provider} · {model}',
  'usage.unknownModelRow': 'Unknown source / {model}',
  'usage.unknownProvider': 'Unknown source',
  'usage.costEquivalent': 'Cost-equivalent',
  'usage.costEquivalentHint': 'Cost-equivalent · cache 0.1x assumption',
  'usage.calls': 'Calls',
  'usage.input': 'Input',
  'usage.output': 'Output',
  'usage.cacheRead': 'Cache read',
  'usage.cacheWrite': 'Cache write',
  'usage.hitRate': 'Hit rate',
  'usage.hitRateUnit': '{pct}%',
  'usage.colorMode': 'Color mode',
  'usage.colorMode.cost': 'Cost',
  'usage.colorMode.hitRate': 'Hit rate',
  'usage.drilldownTitle': '{date} breakdown',
  'usage.dim.agent': 'By agent',
  'usage.dim.provider': 'By provider',
  'usage.dim.model': 'By model',
  'usage.hitRateRankTop': 'Highest hit rate',
  'usage.hitRateRankBottom': 'Lowest hit rate',
  'usage.heatmapLabel': 'Token usage heatmap',
  'usage.heatmapCell': '{date}, {tokens} tokens, {calls} calls, hit rate {hitRate}',
  'usage.heatmapCellNoCache': '{date}, {tokens} tokens, {calls} calls',
  'usage.empty': 'No usage data yet',
  'usage.emptyHint': 'Stats appear after your first AI conversation',
  'usage.drillEmpty': 'No records for this dimension that day',
  'usage.loadError': 'Failed to load',
  'usage.retry': 'Retry',
  'usage.unit.billion': 'B',
  'usage.unit.million': 'M',
  'usage.trend.up': '↑{pct}% vs yesterday',
  'usage.trend.down': '↓{pct}% vs yesterday',
  'usage.trend.flat': 'Flat vs yesterday',
  'usage.close': 'Close',
  'usage.loading': 'Loading…',
  'usage.legend.cost': '0 · 1M · 10M · 100M · 100M+',
  'usage.legend.hitRate': '— · 25% · 50% · 75% · 100%',
  'usage.weekLabel': '{dir}{pct}% vs last week',
  'usage.noData': '—',
  'usage.card.window': 'Whole session',
  'usage.card.total': 'Total',
  'usage.card.net': 'Net',
  'usage.card.hitLine': 'Cache hit {tokens} ({pct}%)',
  'usage.card.cacheHitShort': 'Cache',
  'usage.card.formula': 'Total = cumulative over turns Σ (input incl. cache read/write + output; output incl. reasoning) · Net = max(0, input − cache read) + output',
  'usage.totalFormula': 'Total = cumulative over turns Σ (input incl. cache read/write + output); output includes reasoning',
  'usage.cacheHit': 'Cache hit',
  'usage.estimated': 'Estimated',
  'usage.failedAttempts': 'Failed attempts (est.)',
  'usage.unreported': 'Unreported',
  'usage.badge.estimated': 'Est.',
  'usage.reasoning': 'Reasoning',
  'usage.bar.cumulative': 'Total',
  'usage.bar.round': 'This round',
  'usage.agentLabel.temp': 'Temporary session',
  'usage.agentLabel.botDefault': 'Bot default model',
  'usage.cat.default': 'Bot session',
  'usage.cat.subagent': 'Subagent',
  'usage.cat.small-llm': 'Small LLM',
  'usage.cat.temp': 'Temporary session',
  'usage.cat.system': 'Unattributed',
  'usage.cat.expand': 'Show category detail',
  'usage.cat.collapse': 'Hide category detail',
  'usage.cat.title': 'Category detail',
  'usage.agentLabel.subagent': 'Subagent',
  'usage.agentLabel.smallLlm': 'Small LLM',
  'usage.agentLabel.bot': 'Bot ({name})',
  'usage.agentLabel.autoTitle': 'Auto title',
  'usage.agentLabel.pluginAlloc': 'Plugin allocator',
  'usage.agentLabel.delegateJudge': 'Delegate judge',
  'usage.agentLabel.healthCheck': 'Health check',
  'usage.agentLabel.preCompact': 'Pre-compaction',
  'usage.agentLabel.cardDigest': 'Delegate digest',
  'usage.agentLabel.loopJudge': 'Loop judge',
  'usage.agentLabel.ruleJudge': 'Rule judge',
  'usage.agentLabel.selectionExplain': 'Selection explain',
  'perm.retargetNote': 'target session {from} was unreachable — rerouted here',
  // Approval-card three elements (defect batch 2026-11-19): the command body,
  // why it is flagged, and the scope. Reason/level are copied from the engine's
  // own verdict — the UI never guesses.
  'perm.detail.command': 'Command to run',
  'perm.detail.expand': 'Expand all ({lines} lines)',
  'perm.detail.collapse': 'Collapse',
  'perm.detail.device': 'Device',
  'perm.detail.cwd': 'Working directory',
  'perm.detail.target': 'Target path',
  'perm.detail.remoteExec': '(remote-exec)',
  'perm.detail.noRule': 'fixed confirmation of this gate (no rule hit)',

  // === UI remnant localization (activity bar / panel titles / empty states) ===
  'activity.login': 'Login',
  // The two logged-in hover strings (2026-09-16 login-entry batch): renderAvatar
  // used to write them as Chinese literals, clobbering the i18n'd activity.login.
  'activity.profile': 'Profile',
  'activity.openOfficialSite': 'Open website',
  'activity.pairing': 'Pairing…',
  'activity.usage': 'Usage Dashboard',
  'activity.agents': 'Agents',
  // 2026-09-04 (part B): agents entry becomes the Plugins page (en/zh paired)
  'activity.plugins': 'Plugins',
  'activity.pcControl': 'Computer Control',
  'pcControl.title': 'Computer Control',
  'pcControl.start': 'Start Control',
  'pcControl.stop': 'Stop',
  'pcControl.starting': 'Starting…',
  'pcControl.running': 'Running · top=live desktop (interactive) bottom=terminal',
  'pcControl.stopped': 'Stopped',
  'pcControl.note': 'Gateway machine only · console session required · starts on click, recycled on disconnect · disable via stand.json computerControl.enabled=false',
  'pcControl.screenIdle': 'Idle · click "Start Control" above',
  'pcControl.termExit': 'Terminal exited · code ',
  'pcControl.xtermFail': 'Failed to load terminal component (vendor/xterm)',
  'pcControl.termFail': 'Terminal connection failed',
  'pcControl.screenFail': 'Desktop stream connection failed',
  'activity.settings': 'Settings',
  'activity.newFile': 'New File',
  'activity.newFolder': 'New Folder',
  'activity.openFolder': 'Open Folder',
  'header.voiceOutput': 'Voice output',
  'header.scheduledTasks': 'Scheduled Tasks',
  'header.canvas': 'Canvas',
  'header.newTask': 'New Task',
  'subagents.panelTitle': 'Sub-agents',
  'modal.close': 'Close',
  'rules.cancel': 'Cancel',
  'rules.save': 'Save',
  'bypass.confirmEdits': 'Confirm edits',
  'bypass.autoEdits': 'Auto-approve edits',
  'bypass.autoAll': 'Approve all',
  'agentManager.loading': 'Loading...',
  'agentManager.noAgents': 'No agents configured',
  'agentManager.saved': 'Saved',
  'agentManager.save': 'Save',
  'agentManager.builtinNote': 'Built-in agent: the system prompt is defined in code (read-only); the model chain is adjustable in the /model panel',
  'plugins.list': 'Plugins',
  'plugins.listHint': 'Unified plugin system: skills and MCP enable per plugin. Installed plugins are ready to use. This switch only affects FUTURE task dispatches (nodes already running keep their grant); stopping a plugin goes through the API / CLI (the panel offers no block entry)',
  'plugins.empty': 'No plugins',
  'plugins.stateBlocked': 'Blocked',
  'plugins.typeBot': 'Bot',
  'plugins.typeGeneral': 'General',
  'plugins.builtin': 'Built-in',
  'plugins.typeProjectTagged': 'Project · {projects}',
  'plugins.projectScopeLabel': 'Projects',
  'plugins.projectScopeHintGeneral': 'No projects assigned — general plugin (visible to all project delegates)',
  'plugins.projectScopeHintScoped': 'Visible to the plugin allocator only when delegating to {projects}',
  'plugins.projectScopeEmpty': 'No mounted projects',
  'plugins.projectScopeSave': 'Save',
  'plugins.projectScopeSaving': 'Saving…',
  'plugins.projectScopeClear': 'Clear (General)',
  'plugins.projectScopeSaved': 'Updated projects for "{name}"',
  'plugins.projectScopeFailed': 'Failed to save project scope',
  'plugins.blockedHint': 'Blocked — this plugin is excluded from dispatch and will not be assigned. Unblocking goes through the API / CLI (no panel entry).',
  'plugins.dispatchLabel': 'Dispatch visibility',
  'plugins.dispatchOnTitle': 'Dispatch permission ON — this plugin may be assigned to NEW nodes. Click to stop future dispatches; nodes already running keep their grant',
  'plugins.dispatchOffTitle': 'Dispatch permission OFF — this plugin is not assigned to new nodes. Click to allow future dispatches again',
  'plugins.dispatchBlockedBlocked': 'Blocked — this switch cannot take effect; unblock via the API / CLI (the panel has no entry for this)',
  'plugins.dispatchBlockedTransition': 'A temporary dispatch grant is active — this switch only takes effect once the grant expires or is cleared',
  'plugins.uninstall': 'Uninstall',
  'plugins.uninstallTitle': 'Uninstall plugin',
  'plugins.uninstallConfirm': 'Uninstalling "{name}" removes it from the plugin registry and it will not be reinstalled automatically. Confirming also deletes its plugin directory (local data is unrecoverable); alternatively disable only and keep the directory.',
  'plugins.uninstallDeleteLabel': 'Uninstall & delete directory',
  'plugins.uninstallKeepLabel': 'Disable only (keep directory)',
  'plugins.uninstalled': 'Uninstalled {name}',
  'plugins.migratedHint': 'This package name has been migrated: "{name}" is now installed as "{newName}". Delete the old directory (~/.stand/plugins/{name}/) and reinstall under the new name.',
  'plugins.author': 'by {author}',
  'plugins.compositionSkills': '{n} skill(s)',
  'plugins.compositionMcp': 'MCP: {servers}',
  'plugins.compositionTools': 'builtin tools +{n}',
  'plugins.compositionEngineTools': 'engine tools +{n}',
  'plugins.compositionNoTools': 'Tools: None',
  'plugins.kindAgent': 'Agent',
  'plugins.kindCanvas': 'Canvas',
  'plugins.viewersLabel': 'Canvas viewers',
  'plugins.viewerToggleLabel': 'Enable viewer {viewer}',
  'plugins.viewerBinaryTag': 'Binary',
  'plugins.viewerDisabledTag': 'Disabled',
  'plugins.viewerNotExecutableTag': 'Not executable',
  'plugins.viewerPermissionsLabel': 'Permissions',
  'plugins.viewerPermFileRead': 'Read current file only',
  'plugins.viewerPermExport': 'Export a new file',
  'plugins.viewerPermOpenExternal': 'Open external links',
  'plugins.viewerPermNetwork': 'Blocked in v1 (no network)',
  'plugins.viewerPermLargeFile': 'Read large files',
  'plugins.viewerFacadeHint': 'The extension decides which viewer opens',
  'plugins.viewerErrorTitle': 'Viewer error: {message}',
  'plugins.viewerLoadError': 'Viewer failed to load: {message}',
  'plugins.viewerTimeout': 'Viewer timed out',
  'plugins.viewerOpenDefault': 'Open with default',
  'plugins.viewerRetry': 'Retry',
  'plugins.viewerDisable': 'Disable this viewer',
  'plugins.viewerOpenExternalConfirm': 'Open {url} in the browser?',
  'plugins.viewerHexHint': 'Hex preview (first 4KB)',
  'plugins.viewerDownload': 'Download',
  'plugins.viewerLoadFailed': 'Could not read file bytes',
  'plugins.capBuiltin': 'Builtin tools',
  'plugins.capMcp': 'MCP tools',
  'plugins.capEngine': 'Engine tools',
  'plugins.capSource': 'Source: {source}',
  'plugins.capPermitted': 'Permitted (on-demand mount)',
  'plugins.capDisabled': 'Not permitted (dispatch off)',
  'plugins.capBlocked': 'Blocked (not permitted)',
  'plugins.capNone': 'Tools: None',
  'plugins.statSkills': '{n} skills',
  'plugins.statMcp': '{n} MCP',
  'plugins.rejected': 'Rejected',
  'plugins.addTitle': 'Add plugin',
  'plugins.addHint': 'Paste a Stand plugin install link and review the verified plugin before installing.',
  'plugins.addLink': 'Plugin install link',
  'plugins.addCancel': 'Cancel',
  'plugins.addPreview': 'Preview',
  'plugins.addInstall': 'Install',
  'plugins.addRequired': 'Enter an install link to continue.',
  'plugins.addResolving': 'Checking the plugin source…',
  'plugins.addInstalling': 'Installing plugin…',
  'plugins.addSuccess': 'Plugin installed.',
  'plugins.loading': 'Loading...',
  'plugins.loadFailed': 'Failed to load plugin registry: {error}',
  'plugins.authRequired': 'Not signed in — sign up or log in to use plugins',
  'plugins.builtinBadge': 'built-in',
  'plugins.builtinTitle': 'Built-in agent: defined in code (BuiltinAgents); the panel is read-only',
  'plugins.detail': 'Details',
  // M2 T3 Hub 市场面（#5282）：三面切换 + 可用面 + 市场面 + 详情/安装更新。
  'plugins.facesLabel': 'Plugin views',
  'plugins.faceInstalled': 'Installed',
  'plugins.faceAvailable': 'Available',
  'plugins.faceMarket': 'Market',
  'plugins.retry': 'Retry',
  'plugins.availableHint': 'Installed plugins you can dispatch; open one to see its capabilities and how to mount it',
  'plugins.availableEmpty': 'No plugins available',
  'plugins.availableFailed': 'Failed to load available plugins: {error}',
  'plugins.availableMounted': 'Mounted',
  'plugins.availableMountable': 'Can mount',
  'plugins.availableUnbound': 'Use in a session',
  'plugins.availableUseWhen': 'Use when: {text}',
  'plugins.availableTools': '{n} tool(s)',
  'plugins.marketSearchPlaceholder': 'Search plugins',
  'plugins.marketFaceLabel': 'Filter by capability',
  'plugins.marketFaceAll': 'All',
  'plugins.marketCount': '{n} plugin(s)',
  'plugins.marketEmpty': 'No matching plugins',
  'plugins.marketFailed': "The market can't be reached right now. Please try again later.",
  'plugins.marketUnreachableHint': "The market catalog isn't published (404) or the network is unreachable; if this persists, check the market URL or try again later.",
  'plugins.marketDetailLoading': 'Loading details…',
  'plugins.marketDetailFailed': "Couldn't open the details. Please try again.",
  'plugins.marketInstalled': 'Installed',
  'plugins.marketNotInstalled': 'Not installed',
  'plugins.marketUpdatable': 'Update available',
  'plugins.marketInstall': 'Install',
  'plugins.marketInstalledToast': 'Installed {name}',
  'plugins.marketInstallFailed': "Couldn't install the plugin. Please try again.",
  'plugins.marketInstallUnverified': "The package didn't pass verification, so installation stopped.",
  'plugins.marketVersionGone': 'That version is no longer available. Refresh and try again.',
  'plugins.marketPublisher': 'Publisher',
  'plugins.marketLicense': 'License',
  'plugins.marketSize': 'Size',
  'plugins.marketMinEngine': 'Requires',
  'plugins.marketTags': 'Categories',
  'plugins.marketPermissions': 'Permissions',
  'plugins.marketThirdParty': 'Third-party',
  'plugins.marketVersions': 'Versions',
  'plugins.marketNoDescription': 'No description yet',
  'plugins.prevPage': 'Previous',
  'plugins.nextPage': 'Next',
  'plugins.pageOf': 'Page {page} / {total}',
  'plugins.marketOfficial': 'Official',
  'plugins.marketCommunity': 'Community',
  // Source-managed plugins (2026-11-01 source batch: "runtime plugins should hot-update").
  // Rendered only for packages that carry a source declaration — seed packages are unchanged.
  'plugins.sourceLabel': 'Source {source} · v{version} · {state}',
  'plugins.sourceCurrent': 'up to date',
  'plugins.sourceOutdated': 'update available',
  'plugins.sourceUnreachable': 'source unreachable, keeping the local version',
  'plugins.sourceNotInstalled': 'not installed',
  'plugins.sourceUpdate': 'Update',
  // Self-explaining batch (2026-11-04, rule 8): dropped the parenthetical "(zero restart;
  // the local version stays if this fails)" — capability claim + behaviour promise. The
  // version-migration fact v{from} → v{to} stays.
  'plugins.sourceUpdateTitle': 'Pull and activate: v{from} → v{to}',
  'plugins.sourceUpdated': '{name} updated',
  'explorer.loading': 'Loading...',
  'explorer.empty': 'Empty',
  'flowViewers.saving': 'Saving…',
  'flowViewers.save': 'Save',
  'flowViewers.loading': 'Loading…',
  'flowViewers.saved': '✓ Saved',
  'flowViewers.saveFailed': 'Save failed: {msg}',
  // i18n sweep batch (2026-08-30): entity types / flow terminology / panel strings
  'agentManager.systemPrompt': 'System Prompt',
  'agentManager.viewSource': 'View source',
  'agentManager.viewRendered': 'View rendered',
  // prompt-panel batch (2026-10-09): builtin nebflow detail page prompt face tabs —
  // delegate face (default) + node face. Labels only; prompts come from the
  // `promptFaces` field of GET /api/agents/:name (BuiltinAgents.panelPromptFaces).
  'agentManager.faceDelegate': 'Delegate target',
  'agentManager.faceNode': 'Node (flow node)',
  'agentManager.faceDelegateHint': 'System prompt carried by delegate sessions (delegate terminal semantics).',
  'agentManager.faceNodeHint': 'System prompt carried by flow-node sessions (node terminal-report discipline).',
  'explorer.newFile': 'New File',
  'explorer.newFolder': 'New Folder',
  // === ui-device-faces batch (2026-10-10): face B — remote directories in the file browser ===
  'explorer.loadingRemote': 'Loading directories on {device}…',
  'explorer.listTimeout': 'Directory listing timed out (network congestion or reconnect) — retry to reload',
  'explorer.retry': 'Retry',
  // === canvas-doc-terms batch S2 (2026-11-24): document mention → file browser reveal ===
  'explorer.revealOutsideRoot': 'This path is outside the current explorer root',
  'explorer.revealSwitchRoot': 'Switch to that directory',
  'explorer.revealMissing': 'File not found',
  'explorer.pickupLoading': 'Fetching…',
  'explorer.pickupFailed': 'Fetch failed',
  'explorer.pickupClose': 'Close',
  'explorer.pickupCancel': 'Cancel',
  'explorer.pickupStalled': 'Stalled — cancellable',
  'explorer.remoteReadonly': 'Remote directories are read-only; write actions are unavailable.',
  // === picker-device-switch batch (2026-10-30): explorer device switch button ===
  'explorer.deviceSelectAria': 'Switch browsing device',
  'daemons.delete': 'Delete',
  // === Workspace picker card + in-app directory browser (workspace-picker batch) ===
  'workspacePicker.pickTitle': 'Pick Workspace',
  'workspacePicker.pickHint': 'Click to open the in-app folder browser (browse levels, create folders)',
  'workspacePicker.picking': 'Opening the folder browser…',
  'workspacePicker.pickedEcho': 'Selected: {path}',
  'workspacePicker.browseTitle': 'Pick Workspace',
  'workspacePicker.home': 'Home',
  'workspacePicker.drives': 'This PC',
  'workspacePicker.newFolder': 'New Folder',
  'workspacePicker.folderPlaceholder': 'Folder name',
  'workspacePicker.create': 'Create',
  'workspacePicker.selectHere': 'Select This Folder',
  'workspacePicker.cancel': 'Cancel',
  'workspacePicker.loading': 'Loading…',
  'workspacePicker.empty': 'Empty folder',
  'workspacePicker.readFail': 'Cannot read directory',
  'workspacePicker.mkdirFail': 'Failed to create folder',
  // pickeruni batch: the retired project-directory picker's copy keys relocated
  // into workspacePicker.* (values verbatim unchanged)
  'workspacePicker.projectTitle': 'Select Project Directory',
  'workspacePicker.clear': 'Clear',
  'workspacePicker.gotoPlaceholder': 'Type a path to jump, e.g. ~/Downloads',
  'workspacePicker.go': 'Go',
  'workspacePicker.searchPlaceholder': 'Search in this folder (server-side filter)',
  'workspacePicker.noMatch': 'No subdirectory matches "{query}"',
  'workspacePicker.truncated': '{count} more not shown (of {total})',
  'workspacePicker.hint.truncated': 'Type a path to jump to it, or filter with the search box',
  'workspacePicker.hint.empty': 'Type a path to jump there, or go up one level',
  'workspacePicker.hint.noMatch': 'Clear the search box to restore all; or type a path to jump',
  'workspacePicker.error.invalid': 'Invalid path',
  // === ui-device-faces batch (2026-10-10): picker device mode (remote leg, read-only) ===
  'workspacePicker.deviceTitle': 'Choose a directory on {device}',
  'workspacePicker.deviceNote': 'Remote directories are read-only — the directory must already exist (missing items are reported, never created).',
  // Device share-whitelist denial = expected readable state (2026-10-30 fix-1 batch,
  // "start from the home directory"): localized "not shared + the way out" copy in
  // place of the peer's raw English error.
  'workspacePicker.deviceShareDenied': 'This directory is not shared by {device} — remote browsing is limited to registered project workspaces, captures and uploads on it. To browse other locations such as the home directory, add them to that device\'s deviceShare.extraPaths config and retry.',
  // === picker-device-switch batch (2026-10-30): in-picker device switcher row ===
  // thisDevice = fallback label when the roster self name is unavailable (never the
  // bare string "local"); offline tag / menu foot reuse project.deviceOfflineTag /
  // project.deviceMenuFoot (reuse-before-create).
  'workspacePicker.thisDevice': 'This device',
  'workspacePicker.deviceSelectAria': 'Choose which device to browse',

  // === Device-conversation server switch, MVP-2 (2026-09-15): device receipts ===
  // 🔴 `messages.deviceRetention`（P10 留存明示句）已删 —— 作者 2026-09-15 令
  // ⑤b「不要显示 Cloud keeps messages for 7 days; this device keeps them
  // permanently. 这样的信息」⇒ 渲染点、双语键、CSS 规则同批删除（禁死键）。
  'messages.deviceDescSaveFailed': 'Could not save the device description.',
  'messages.deviceSent': 'Sent',
  'messages.deviceRead': 'Read',
  // === friend/group receipt slot (R5 two cells · source contract v1.2) ===
  // 🔴 The only new copy in this batch (2 keys; see the report's copy declaration):
  // the contract §1.1 bubble wording `read {readCount}/{memberCount}` for groups,
  // plus the same derivation's delivered count. Direct/device faces add none.
  'messages.receiptSentCount': 'Sent {sent}/{total}',
  'messages.deliverySending': 'Sending',
  'messages.deliverySent': 'Sent',
  'messages.deliveryDelivered': 'Delivered',
  'messages.deliveryFailed': 'Failed',
  'messages.retryFailedBatch': '{n} message(s) failed to send',
  'messages.retryAll': 'Retry',
  'messages.deviceServerUnavailable': 'Server history unavailable — showing this device\'s local history.',
  'messages.deviceSendFailed': 'Message not sent. Nothing was lost — try again.',
  'messages.deviceSendUnavailable': 'This device\'s identity is unavailable — sending is off.',

  // === Device-conversation unification, MVP-1 (2026-09-15): panel title / device section / device rows ===
  'contacts.sectionDevices': 'Devices',
  'contacts.sectionFriends': 'Friends',
  'contacts.devicesEmpty': 'No other devices',
  'messages.deviceTag': 'Device',
  'contacts.createBot': 'Create Bot',
  'contacts.botEmpty': 'No Bots yet',
  'contacts.botSearchEmpty': 'No matching Bots',
  'contacts.botProfileCard': 'Profile',
  'contacts.botRemove': 'Remove',
  'contacts.botDeleteSwipe': 'Delete',
  'contacts.botDeleteTitle': 'Delete Bot',
  'contacts.botDeleteConfirm': 'Delete bot "{name}"? This cannot be undone.',
  'contacts.botRowSub': 'Bot · {n} plugins',
  'contacts.botRowSubOne': 'Bot · {n} plugin',

  // === ctxthresh batch (Nebula-window compaction threshold): `ctxthresh.title`
  // (the ring's aria-label) was removed with the 2026-10-23 context-usage
  // display retirement — author order verbatim 「把桌面端的上下文用量显示也去掉」.
  // Anti-revival pin: tests/remove-context-usage.spec.mjs. ===

  // === Bundled-content localization (contenti18n batch, 2026-09-15) ===
  // Range = the default install set only (seed/manifest.json items: 3 plugins +
  // 4 agents = 7 entries). Keys are `content.<kind>.<id>.<field>`;
  // the resolver + fallback chain (locale → en → server value) lives in
  // js/contentI18n.js. zh values are the server values VERBATIM (no semantic
  // rewrite); en values are translations. Keep en/zh key sets symmetric —
  // scripts/verify-i18n-sweep.cjs asserts Object.keys(zh).length === Object.keys(en).length.
  'content.plugin.visual-report.name': 'visual-report',
  'content.plugin.visual-report.desc': 'Visual reporting and human-readable report pack — nodes gain the ability to produce charts with professional tools (matplotlib/graphviz/plotly), turn a human-readable report into a one-screen conclusion a person can read, and deliver artifacts to disk with an absolute path (display and opening belong to the Bot; Pop is not invoked). Use for drawing charts, architecture diagrams and flow diagrams, data visualization, producing figures for a document, visual briefings, writing reports meant for people, delivery documents, acceptance reports, research reports, retrospective reports, summaries written for the project owner, compressing an over-long report, and keeping process artifacts separate from deliverables. Bundles skill: visual-report (chart / architecture-diagram / flow-diagram generation rules: palette, typography, annotation, layout aesthetics, a budget of at most 3 figures per document; human-readable delivery conventions: four-part skeleton, length budget; md rules: inline images, jumpable tables of contents, LaTeX formulas). Not for packaging plugins (use nebflow-plugin-creator); for HTML card styling use design-cards. Component surface: no mcp.json, no tool extensions.',
  'content.project.general.name': 'general',
  'content.project.general.desc': 'General-purpose project for executing general tasks: any domain, one-off or recurring; the Bot dispatches, nodes execute.',

  // === Bundled-content localization — legacy bundled SKILL descriptions
  // (skillsi18n batch, 2026-09-15; pure data, zero code change) ===
  // Key form = `content.skill.<plugin>/<skill>.desc`, i.e. the skill id as
  // PluginRegistry emits it (`s"$pname/${sd.last}"`), resolved at the render
  // point js/plugins.js:248.
  'content.skill.nebflow-plugin-creator/description-quality.desc': 'Operating manual for the {brand} plugin manifest description spec — the five-part description as the single source of description, the method for bounding the core trigger vocabulary (all-hit determination), the M1-M15 criteria, and four worked good/bad examples; work through it item by item when writing or reviewing a plugin.json description.',
  'content.skill.nebflow-plugin-creator/plugin-packaging.desc': 'Execution manual for packaging a capability requirement into a compliant {brand} plugin pack — the whole pipeline (three-input form determination: migrating an existing skill / MCP server configuration / a spoken capability description → generation → mechanical self-check → delivery), including the handling of six forks and the \'takes effect once written to disk\' delivery convention; follow this manual when a node is assigned a packaging / build-a-plugin task.',
  'content.skill.visual-report/visual-report.desc': 'Visual reporting toolkit. Generate SVG figures with professional tools (matplotlib/graphviz/plotly and the like); after writing them to disk, give the absolute path in the delivery text (display belongs to the Bot — nodes do not invoke Pop). Use when you need to draw charts, architecture diagrams or flow diagrams, when you need data visualization, or when you need a visual report.',

  // === Social interface cards (socpanel batch, 2026-09-19) — pure append ===
  // Key-for-key mirror of the zh-CN block (gate: equal key sets, both sides
  // non-empty). Definition/data lives in js/socialChannels.js.
  // 🔴 Phase 1 opens no real channel. Keep this text free of the
  //    fake-connection vocabulary (W6). The remote-access face is HELD for the
  //    author ruling (O1–O5): no link, no QR code, no guessed address.
  'social.title': 'Social channels',
  'social.btn.title': 'Phone access — social channel configuration',
  'social.remote.title': 'Phone remote access',
  'social.remote.suspended': 'Remote access from your phone is not available yet.',
  'social.remote.safetyKey': 'Security boundary: a remote-access link is equivalent to an access credential — never forward it to anyone.',
  'social.remote.safetyPlain': 'Plain HTTP: not encrypted on the local network — trusted networks only.',
  'social.action.save': 'Verify and save',
  'social.action.saving': 'Saving…',
  'social.action.saved': 'Saved',
  'social.action.saveFailed': 'Save failed ({code})',
  'social.action.notReady': 'Channel state not loaded yet — reconnecting, please retry',
  'social.action.recheck': 'Check again',
  'social.requiredMissing': 'Please complete: {fields}',
  'social.action.close': 'Close',
  // social-fix-confirm (author order 2026-10-09, §16-collected): the unbind
  // glass confirm — {name} carries the channel display name; the confirm
  // button reuses each channel's existing archive.action word.
  'social.archive.confirmTitle': 'Unbind',
  'social.archive.confirmMsg': 'After unbinding, the channel must be scanned in again. Unbind "{name}"?',
  'social.secret.placeholder': 'Paste the credential (never echoed back)',
  'social.secret.stored': 'Written · not echoed',
  'social.secret.empty': 'Not written',
  // social-fix (author ruling 2026-09-28): the mechanical probe line is
  // retired from the UI — the same probe face renders as two plain-language
  // states now (internal triples unchanged: data source untouched, render
  // layer only).
  'social.credential.missing': 'Credential missing: the configured secret file does not exist or is unreadable. Scan to bind again.',
  'social.hint.missingRef': 'Referenced file does not exist: {path}',
  'social.hint.modeBad': 'Wrong permissions (expected rw-------): {path}',
  'social.hint.pattern': 'Field format mismatch: {field}',
  // 'social.hint.health' retired 2026-10-29 (author ruling: process self-heal
  // states render nothing on the user face) — seal: UserFaceProcessStateSealSpec.
  'social.status.notConfigured': 'Not configured',
  'social.status.configuredNotLinked': 'Configured · not linked',
  'social.status.configInvalid': 'Invalid configuration',
  'social.status.connected': 'Connected',
  'social.status.failed': 'Failed',
  'social.wechat.name': 'WeChat',
  'social.wechat.desc': 'Credential set for a WeChat official account. This phase stores the configuration only — no outbound channel is opened.',
  'social.wechat.field.appId': 'App ID',
  'social.wechat.field.appSecret': 'App secret',
  'social.wechat.field.token': 'Verification token',
  'social.wechat.field.aesKey': 'Encoding AES key',
  // wechat-ilink (chain-wechat-impl, author ruling 2026-09-30, option (B)): the
  // separate iLink channel id, coexisting with the official-account card above.
  // weixin-scanbind (author directive 2026-10-03): the card is unsealed and
  // joins the scanBind family — scan/archive copy added, same shape as feishu.
  'social.weixinIlink.name': 'WeChat (iLink)',
  'social.weixinIlink.desc': 'WeChat iLink bot: scan to store credentials — messages land in the bound session. The sidecar runs locally and obtains the login QR code.',
  'social.weixinIlink.field.botToken': 'Bot token',
  'social.weixinIlink.field.ilinkBotId': 'Bot ID',
  'social.weixinIlink.field.ilinkUserId': 'Signed-in user ID',
  'social.weixinIlink.field.baseurl': 'API base URL',
  'social.weixinIlink.field.sidecarUrl': 'Side-car URL (optional)',
  'social.weixinIlink.field.allowedIlinkUserIds': 'Sender allowlist (optional)',
  'social.weixinIlink.scan.starting': 'Requesting a QR code…',
  'social.weixinIlink.scan.waiting': 'Scan with WeChat, then confirm on your phone',
  'social.weixinIlink.scan.confirmed': 'Confirmed on the phone — writing the credentials…',
  'social.weixinIlink.scan.done': 'Bot signed in — credentials stored',
  'social.weixinIlink.scan.failed': 'Scan-bind failed: {reason}',
  'social.weixinIlink.scan.notConfigured': 'WeChat iLink setup is incomplete.',
  'social.weixinIlink.scan.userCode': 'Confirmation code: {code}',
  'social.weixinIlink.scan.qrFallback': 'If the code does not display, open this link on your phone:',
  'social.weixinIlink.archive.action': 'Unbind',
  'social.weixinIlink.archive.doing': 'Unbinding…',
  'social.weixinIlink.archive.done': 'Unbound — credentials kept',
  'social.weixinIlink.archive.hint': 'Unbind: stops the channel and returns the card to the not-created state. Credentials are kept — nothing is deleted.',
  'social.feishu.name': 'Feishu',
  // social-fix (2026-09-28): the manual-fill instruction is gone with the form.
  'social.feishu.desc': 'Create a Feishu enterprise app with bot capability, paste App ID and App Secret, then Verify and save. Set the event token in the app.',
  'social.feishu.field.appId': 'App ID',
  'social.feishu.field.appSecret': 'App secret',
  'social.feishu.field.verificationToken': 'Verification token',
  'social.feishu.field.encryptKey': 'Encrypt key (optional)',
  'social.feishu.field.allowedOpenIds': 'Member allowlist (optional)',
  'social.feishu.field.region': 'Region',
  'social.feishu.region.feishu': 'Feishu (China)',
  'social.feishu.region.lark': 'Lark (international)',
  // feiscanbind (2026-09-27): scan-to-create copy (§16-collected).
  // social-fix (2026-09-28): the QR block lives INSIDE the card — no
  // sub-dialog title, no scan action button, no manual fallback.
  'social.feishu.scan.starting': 'Requesting a QR code…',
  'social.feishu.scan.waiting': 'Scan with the Feishu app, then confirm on your phone',
  'social.feishu.scan.confirmed': 'Confirmed on the phone — creating the app…',
  'social.feishu.scan.done': 'App created and connected',
  'social.feishu.scan.failed': 'Scan-bind failed: {reason}',
  'social.weixinIlink.sidecarGuide': 'The Weixin sidecar is not ready. It is the local protocol client that obtains the login QR code. Check that Node.js 22.13.0+ is installed; run `node tools/weixin-sidecar/shim.mjs` from the Stand installation directory (default listener: 127.0.0.1:8787), then select “Check again”.',
  'social.weixinIlink.sidecarNotInstalled': 'Node.js was not detected, so the Weixin sidecar cannot start. Install Node.js 22.13.0+, run `node tools/weixin-sidecar/shim.mjs` from the Stand installation directory, then select “Check again”.',
  'social.weixinIlink.sidecarStopped': 'The Weixin sidecar is installed but not running. Run `node tools/weixin-sidecar/shim.mjs` from the Stand installation directory (default listener: 127.0.0.1:8787), then select “Check again”.',
  'social.weixinIlink.sidecarUnreachable': 'A Weixin sidecar process was detected, but 127.0.0.1:8787 is unreachable. Check the process and listening port, then select “Check again”.',
  'social.feishu.scan.userCode': 'Confirmation code: {code}',
  'social.feishu.scan.qrFallback': 'If the code does not display, open this link on your phone:',
  'social.feishu.archive.action': 'Unbind',
  'social.feishu.archive.doing': 'Unbinding…',
  'social.feishu.archive.done': 'Unbound — credentials kept',
  'social.feishu.archive.hint': 'Unbind: stops the bridge and returns the card to the not-created state. Credentials are kept — nothing is deleted.',
  'social.feishu.defaultSession.saved': 'Default session saved',
  'social.feishu.defaultSession.saveFailed': 'Save failed ({code})',
  'social.telegram.name': 'Telegram',
  'social.telegram.desc': 'Credential set for a Telegram bot. This phase stores the configuration only — no outbound channel is opened.',
  'social.telegram.field.botToken': 'Bot token',
  'social.telegram.field.chatId': 'Target chat ID',
  'social.telegram.field.apiBase': 'API base URL',
  // secrets-frontend (2026-09-27): the standalone secrets dialog (§16-collected
  // copy). 行内化 (author ruling 2026-10-09 07:42): the editor modal and the
  // FAB are retired — everything happens inline in the rows. The value field
  // shows placeholder dots at rest; the eye fetches the single authenticated
  // read on demand and re-masking clears it back to the placeholder; the list
  // and every other copy stay value-free (secrets-readback batch, 2026-10-09).
  'secrets.title': 'Secrets',
  // Secrets-missing banner (#5492, secretsBanner.js): copy is value-free (count + refs only).
  'secrets.missingBanner': '{count} model keys are missing on this machine; model calls will fail',
  'secrets.missingBannerOne': '1 model key is missing on this machine; model calls will fail',
  'secrets.repairNow': 'Repair now',
  'secrets.viewDetail': 'Details',
  'secrets.repairRunning': 'Repairing…',
  'secrets.repairOk': 'Repaired — the missing keys are restored',
  'secrets.repairPartial': 'Repair finished; {count} still missing (absent from the cloud)',
  'secrets.repairFailed': 'Repair failed: {reason}',
  'secrets.repairNeedLogin': 'Not signed in — account sync repair needs a sign-in first',
  'secrets.missingDetailTitle': 'Missing key references',
  'secrets.missingDetailHint': 'Signed-in devices can restore them via account sync; you can also re-enter the keys in Settings.',
  'secrets.close': 'Close',
  'secrets.tailAdd': '＋ Add Secret',
  'secrets.name': 'Name',
  'secrets.nameHint': 'Lowercase service-purpose, e.g. aliyun-oss',
  'secrets.value': 'Value',
  'secrets.dotsPlaceholder': '••••••',
  'secrets.showValue': 'Show value',
  'secrets.hideValue': 'Hide value',
  'secrets.rowHint': 'Click to edit in place',
  'secrets.overwriteHint': 'Typing overwrites the stored value — Enter or Save commits; clicking away saves and collapses; Esc discards and collapses.',
  'secrets.valuePlaceholder': 'Paste the value. You can view and edit it later from this panel.',
  'secrets.delete': 'Delete',
  'secrets.save': 'Save',
  'secrets.saved': 'Saved ✓',
  // The two-state permission badge keys are retired with the badge itself
  // (层级收进批, author ruling 2026-11-01: the badge concept is gone; en/zh
  // drop the same keys in the same batch).
  'secrets.referencedBy': 'Referenced by {refs}',
  // 可查询批 (author ruling 2026-11-18 21:31): description + keyword tags +
  // the query-face copy. Same key set as zh-CN, same batch.
  'secrets.searchPlaceholder': 'Search name, description, tags or consumers…',
  'secrets.description': 'Description',
  'secrets.descriptionPlaceholder': 'What is this credential for? (queryable; not a value)',
  'secrets.tags': 'Tags',
  'secrets.tagsPlaceholder': 'Add tags (Enter or comma), e.g. cloud, deploy',
  'secrets.removeTag': 'Remove tag {tag}',
  'secrets.path': 'Path',
  'secrets.count': '{n} secret(s)',
  'secrets.countFiltered': '{n} of {total} secret(s)',
  'secrets.clearFilters': 'Clear filters ✕',
  'secrets.noMatch': 'No secrets match. Try another keyword, or clear the filters to see all.',
  'secrets.deleteTitle': 'Delete secret',
  'secrets.deleteConfirm': 'This cannot be undone. Delete "{name}"?',
  'secrets.deleteConfirmRefs': '"{name}" is referenced by: {refs}. Deleting breaks them. This cannot be undone.',
  'secrets.empty': 'No secrets yet. Add one and services or agents can reference it by path — values stay viewable and editable from this panel.',
  'secrets.invalidName': 'Use lowercase letters, digits, ".", "-", "_" — start with a letter or digit, at most 64 characters.',
  'secrets.reservedName': 'Names starting with "social-" or "daemon-" are managed by their own panels.',
  'secrets.error.notFound': 'That secret no longer exists — it may have been deleted elsewhere.',
  'secrets.error.conflict': 'The secret already exists, or is still referenced. Resolve the reference before deleting.',
  'secrets.error.emptyValue': 'Enter a value first.',
  'secrets.error.io': 'Secrets request failed ({code}). Check the gateway connection and try again.',
  // === Phase 3b session rail: paste-ticket entry (ws.js stage B) ===
  // Shown when the WS handshake is rejected and no long-lived credential can
  // rescue it (the tokenized startup URL no longer exists). The user pastes a
  // one-time console ticket (CLI: `nebflow token`); the redemption face
  // (?ticket=) exchanges it for an HttpOnly session cookie.
  'ws.ticketEntry.notify': 'Sign-in required — click the sign-in button to continue with your {lowerBrand} account',
  // Turn activity strip (activity.title/activity.count, conversation-liveness
  // batch 2026-10-22) fully retired — author order 2026-10-23 verbatim
  // 「这个活动面板我不是让删掉吗，就是对话框上面这个」.
  // Anti-resurrection pin: tests/turn-activity-stream.spec.mjs.
  // === mobile-mockup-375 v3 implementation batch (mockup 20261020_214500) ===
  // Profile panel (extension 3: header avatar entry + avatar/name quick settings)
  'profile.title': 'Agent',
  'profile.openAria': 'Agent profile',
  'profile.upload': 'Upload avatar',
  'profile.nameLabel': 'Name',
  'profile.namePlaceholder': 'Type a name, press Enter to save',
  'profile.note': 'Avatars are saved locally first (per agent), then synced to every signed-in device of this engine; names save on Enter (across devices).',
  // Task panel (v3.5: secondary-liquid task surface)
  'taskpanel.title': 'Tasks',
  // ── To-do list face (ReminderIsland replica batch 2026-11-02; L10n pairs ported verbatim) ──
  // Two-field split (todo name+detail batch, 2026-11-05).
  // 新建抽屉（todo-fullbleed 批 2026-11-05：手机页面态新建入口改底部抽屉）
  // ── Mobile to-do page, Apple Reminders information architecture (implementation
  //    batch 2026-11-02; shared by the three pages) ──
  // Quick-decision face (todo-quick-decision, 2026-11-18): entry label, card
  // reading, and the "answering is not wired" fact line (same fact as the list
  // page's decision rows).
  // Todo inbox UI batch (author order 2026-11-21 ⑤): the top-right filter key, the
  // two panel row labels, and the two distinct empty-state facts.
  // Top floating "⋯" two-level menu (todo-mobile-topmenu batch 2026-11-06)
  // item box (impl-row-reply batch 2026-11-06)
  // ── Perception domain (mail-perception-impl batch) ──
  'perception.title': 'Perception',
  'perception.close': 'Close',
  'perception.footerPrivacy': 'Processed locally · mail never leaves this device',
  'perception.mailEntry': 'Mail',
  'perception.notConfigured': 'No mailbox connected yet',
  'perception.setupTitle': 'Connect a mailbox',
  'perception.setupDesc': 'Two steps: your address and an auth code. New mail is pushed automatically — spam filtered, codes filled on arrival.',
  'perception.connect': 'Connect',
  'perception.authFailTitle': 'Sign-in failed',
  'perception.authFailDesc': 'The auth code is incorrect or expired. Please re-enter it.',
  'perception.reconnect': 'Reconnect',
  'perception.removeMailbox': 'Remove mailbox',
  'perception.backoffTitle': 'Network unstable',
  'perception.backoffDesc': 'Recovering automatically — new mail is kept on this device and delivered right after.',
  'perception.pausedBanner': 'Paused — mail will not be fetched',
  'perception.quietLine': 'New mail goes to your agent automatically — ads and spam are filtered out.',
  'perception.configBtn': 'Mail settings',
  'perception.toggleTitle': 'Pause / resume',
  'perception.cfgTitle': 'Connect mailbox',
  'perception.cfgSub': 'Just the address and an app password — everything else is automatic.',
  'perception.cfgAddress': 'Email address',
  'perception.cfgAuthCode': 'App password',
  'perception.cfgAuthCodeHint': 'Generated in your mailbox settings — not your login password',
  'perception.cfgAutoNote': 'Server and ports are configured automatically',
  'perception.cfgAutoResolved': 'Recognized {addr} — will connect to {resolved}',
  'perception.cfgAutoUnknown': 'Could not recognize this mail domain · please fill in the servers under Advanced',
  'perception.relayTimeout': 'The cloud relay got no answer from this machine in time (Host did not answer in time) · the connection may have completed in the background — open the panel to check; if it repeats, check this machine\'s network and tunnel',
  'perception.netFail': 'Network request failed · make sure the local console is reachable, then retry',
  'perception.cfgAdvanced': 'Advanced',
  'perception.cfgImapHost': 'Incoming server (IMAP)',
  'perception.cfgSmtpHost': 'Outgoing server (SMTP)',
  'perception.cfgPort': 'Port',
  'perception.cfgDisplayName': 'Sender name',
  'perception.cfgDisplayNamePh': 'Optional, shown on outgoing mail',
  'perception.cfgTrusted': 'Trusted senders',
  'perception.cfgTrustedPh': 'Optional, comma separated — only these are delivered',
  'perception.cfgTrustedHint': 'Leave empty to let all new mail in',
  'perception.cancel': 'Cancel',
  'perception.cfgNeedBoth': 'Please provide both the address and the app password',
  'perception.cfgTesting': 'Connecting…',
  'perception.cfgConnected': 'Connected',
  'perception.cfgConnectedInbox': 'Connected · inbox {n} messages',
  'perception.cfgConnectedStats': 'Connected · inbox {n} messages, {u} unread',
  'perception.cfgFailed': 'Connection failed — check the address and app password',
  'perception.sessionExpired': 'Session expired — re-entering the console…',
  'perception.to': 'To',
  'perception.cc': 'Cc',
  'perception.bcc': 'Bcc',
  'perception.subject': 'Subject',
  'perception.subjectPh': 'Subject',
  'perception.bodyPh': 'Body…',
  'perception.send': 'Send',
  'perception.sendAsIs': 'Send as is',
  'perception.openCanvas': 'Edit in Canvas',
  'perception.abandon': 'Discard',
  'perception.showDetails': 'Show details',
  'perception.hideDetails': 'Hide details',
  'perception.staleNote': 'This mail changed — review it in Canvas before sending.',
  'perception.sendFailed': 'Send failed',
  'perception.draftGone': 'Draft no longer exists',
  'perception.newMail': 'New mail',
  'perception.receiptSent': 'Sent',
  'perception.receiptFail': 'Send failed',
  'perception.attachments': 'Attachments',
  'perception.otpFill': 'Click to fill the code',
  'perception.otpArrived': 'Code arrived',
  'perception.otpSource': 'New mail',
  'perception.answerSent': 'Sent as drafted',
  'perception.answerAbandoned': 'Draft discarded',
  'perception.abandoned': 'Discarded — the mail will not be sent',
  'perception.tbBold': 'Bold',
  'perception.tbItalic': 'Italic',
  'perception.tbUl': 'Bulleted list',
  'perception.tbOl': 'Numbered list',
  'perception.tbQuote': 'Quote',
  'perception.tbLink': 'Link',
  'perception.linkPrompt': 'Link URL',
  'perception.removeAtt': 'Remove',
  'perception.attMissingNote': 'One or more attachment files are missing — sending is disabled. Remove the chip (×) in Canvas and retry.',
  'perception.removeAddr': 'Remove',
  'perception.toPh': 'Recipient address, Enter to add',
  'perception.addrPh': 'Type an address, Enter to add',
  'perception.ccBcc': 'Cc / Bcc',
  // === schedule-created-card batch (2026-11-05): in-message schedule/todo card ===
  'schedCard.kindTask': 'Scheduled task',
  'schedCard.kindTodo': 'Todo',
  'schedCard.statusActive': 'Active',
  'schedCard.statusWriting': 'Saving',
  'schedCard.statusPaused': 'PAUSED',
  'schedCard.statusDone': 'Done',
  'schedCard.statusCancelled': 'Cancelled',
  'schedCard.statusGone': 'Not in list',
  'schedCard.createdAt': 'created {at}',
  'schedCard.repeatOnce': 'One-shot',
  'schedCard.repeat.hourly': 'Hourly',
  'schedCard.repeat.daily': 'Daily',
  'schedCard.repeat.weekly': 'Weekly',
  'schedCard.expand': 'Expand',
  'schedCard.collapse': 'Collapse',
  'schedCard.edit': 'Edit',
  'schedCard.cancel': 'Cancel',
  'schedCard.save': 'Save',
  'schedCard.saving': 'Saving',
  'schedCard.discard': 'Discard',
  'schedCard.fieldContent': 'Content',
  'schedCard.fieldProject': 'Project',
  'schedCard.fieldTriggerAt': 'Trigger at',
  'schedCard.fieldRepeat': 'Repeat',
  'schedCard.projectPlaceholder': 'Project label (empty = ungrouped)',
  'schedCard.confirmCancelAsk': 'Cancelled entries never fire again.',
  'schedCard.confirmCancel': 'Cancel it',
  'schedCard.cancelling': 'Cancelling',
  'schedCard.keep': 'Keep',
  'schedCard.noChange': 'Nothing changed',
  'schedCard.readFailed': 'Engine state not read back',
  // Card-click leg (todo-card-click-left, 2026-11-18): the whole card appends a `#` reference.
  'schedCard.refHint': 'Click the card to reference this todo as #',
  'schedCard.errOffline': 'Not connected to the engine — change not submitted',
  'schedCard.errTimeout': 'No engine receipt — change unconfirmed',
  'schedCard.errGone': 'Entry no longer exists — change not saved',
  'schedCard.errEngine': 'Engine rejected: {detail}',
  'schedCard.errGeneric': 'Write failed — change not saved',
  // ── profile-multidevice batch (single-page profile / read-only identity / device list) ──
  // Device-switch batch (author rulings 2026-12-12 ①/②/④): switchable rows carry neither a
  // visible "Switch" label nor a `›` chevron (row hover/press highlight carries the affordance),
  // and offline/unknown peers are not rendered at all, so the read-only list retires outright.
  // Keys left without a call site retire with it: `deviceSwitch`, `deviceSection` /
  // `deviceSignOut*`, `deviceUnavailable` / `deviceOffline` (offline rows are gone),
  // `deviceLastSeen` / `deviceSeen*` (the "last active" column goes with the list).
  'profile.deviceConsole': 'Switch device console',
  'profile.deviceCurrent': 'This device',
  'profile.deviceSwitchTo': 'Switch to {name}',
  'settings.profileAccountSection': 'Account',
  'settings.profileMemorySection': 'Profile & Memory',
  'profile.deviceOnline': 'Online',
  'profile.deviceOffline': 'Offline',
  'profile.deviceStatusUnknown': 'Status unknown',
  // Stage 1 ④: device list grouped by kind (engine = existing switch section;
  // desktop/mobile clients = display-only rows, never switch targets).
  'profile.deviceDesktopGroup': 'Desktop clients',
  'profile.deviceMobileGroup': 'Mobile',
  'profile.deviceNone': 'The account service returned no device list.',
  'profile.githubUnavailable': 'The account service returned no GitHub username (that reading comes from the GitHub account sent at sign-in).',
  // `profile.signedIn` removed with the me-page name block: identity readings live in one place only.

  // external-open batch (2026-11-19, author order "support pulling external files
  // into canvas"): dialog copy + a user-readable sentence per server refusal reason
  // (the reason vocabulary mirrors ExternalOpenRoutes / ExternalOpenPolicy).
  'externalOpen.title': 'Open external file',
  'externalOpen.hint': 'Paste an absolute path to a readable file, or an http(s) link; remote content is stored before it opens.',
  'externalOpen.placeholder': '/Users/.../report.pdf or https://example.com/pic.png',
  'externalOpen.open': 'Open',
  'externalOpen.cancel': 'Cancel',
  'externalOpen.paste': 'Paste',
  'externalOpen.busy': 'Opening...',
  'externalOpen.empty': 'Paste an absolute path or a link first.',
  'externalOpen.clipboardEmpty': 'The clipboard holds no text.',
  'externalOpen.clipboardBlocked': 'This browser will not let the page read the clipboard; press Command-V / Ctrl-V in the field instead.',
  'externalOpen.failed': 'Could not open: {msg}',
  'externalOpen.err.credentialPath': 'This is a credential location or a credential-shaped file (~/.ssh, ~/.aws, the secrets subtree, auth.json, *.pem ...) - this entry point always refuses it.',
  'externalOpen.err.credentialHardlink': 'This file shares an inode with a credential file (hard link); refused.',
  'externalOpen.err.privateAddress': 'This link points at a loopback / private / link-local / metadata address; fetching it is refused.',
  'externalOpen.err.scheme': 'Only http and https links are allowed.',
  'externalOpen.err.host': 'This link has no usable host name.',
  'externalOpen.err.malformed': 'This is not a valid link.',
  'externalOpen.err.unresolved': 'This domain resolves to no address.',
  'externalOpen.err.redirects': 'Too many redirects (a redirect into a private address is refused as well).',
  'externalOpen.err.tooLarge': 'The file exceeds this entry point size limit.',
  'externalOpen.err.timeout': 'The fetch timed out (connect or total deadline).',
  'externalOpen.err.fetchFailed': 'The fetch failed (the origin answered an error or the connection dropped).',
  'externalOpen.err.notFound': 'There is no readable regular file at this path.',
  'externalOpen.err.notAbsolute': 'Give an absolute path (starting with / or ~/).',
  'clientVersion.upgradeNotice': 'Client {client} is older than the engine ({min}); an upgrade is suggested.',
  // Stage 1 ①: out-of-window read-only degradation (pinned upgrade entry + one notice line).
  'clientReadOnly.message': 'This version is out of date, so the app is read-only for now: you can still browse, but sending messages and running actions are paused. Upgrade to restore them.',
  'clientReadOnly.upgrade': 'Upgrade',
  // open-with-fix batch (author 2026-12-14): the three states of the "open with" menu.
  'project.openAppsLoading': 'Detecting local apps…',
  'project.openAppsFailed': 'Local app detection failed ({reason}) — reopen this menu to retry',
  'project.openAppsNoEditor': 'No installed editor was detected',
  'project.openAppsNoFileManager': 'No file manager found on this host',
  // Background disposition batch B4 (2026-12-15): terminal display rows for
  // background tasks cut off by a restart (interrupted-by-restart = truncated /
  // remote unreachable; broken = the remote peer already ended).
  'bg.interruptedByRestart': 'Interrupted by restart',
  'bg.broken': 'Peer ended',
  // recording-panel-mobile batch 2c (2026-12-15): phone layer list/detail copy.
  'recording.mobile.searchBtn': 'Search recordings',
  'recording.mobile.importBtn': 'Import recording',
  'recording.mobile.listFindPlaceholder': 'Search recordings',
  'recording.mobile.findBtn': 'Search transcript',
  'recording.mobile.findPlaceholder': 'Search transcript',
  'recording.mobile.today': 'Today',
  'recording.mobile.earlier': 'Earlier',
  'recording.mobile.noMatch': 'No matching recordings',
  'recording.mobile.engineNone': 'Set up transcription',
  'recording.mobile.engineManage': 'Manage engines…',
  'recording.mobile.engineSheetTitle': 'Transcription engines',
  'recording.mobile.speakerTitle': 'Speaker',
  'recording.mobile.vpToggle': 'Register voiceprint to recognize later',
  'recording.mobile.vpRegisterNote': 'Uses the {time} this speaker talks in this recording to recognize them. Applies to all recordings once registered.',
  // Recording panel: project term-list picker + in-app direct recording (author order 2026-12-16).
  'recording.project.label': 'Project',
  'recording.project.none': 'No project',
  'recording.project.aria': 'Linked project (attaches its term list on import)',
  'recording.record.startBtn': 'Start recording',
  'recording.record.stopBtn': 'Stop recording',
  'recording.record.cancelBtn': 'Discard recording',
  'recording.record.recording': 'Recording {time}',
  'recording.record.defaultTitle': 'Recording {stamp}',
  'recording.record.uploading': 'Saving recording…',
  'recording.record.micDenied': 'Microphone permission denied — allow it in the browser settings.',
  'recording.record.micUnavailable': 'No microphone is available.',
  'recording.record.unsupported': 'This browser does not support in-app recording; import an audio file instead.',
  'recording.record.unsupportedLegacyShell': 'This Stand app version is too old for in-app recording — update the Stand app and try again.',
  'recording.record.failed': 'Recording failed — please try again.',
  'recording.record.recordingTitle': 'Recording',
  'recording.record.pausedTitle': 'Paused',
  'recording.record.pauseBtn': 'Pause',
  'recording.record.resumeBtn': 'Resume',
  'recording.record.saving': 'Saving…',
  'recording.record.saved': 'Saved {time}',
  'recording.record.savedAt': 'Saved {size} · {when}',
  'recording.record.saveRetrying': 'Network unstable — retrying save…',
  'recording.record.saveFailed': 'Save failed — check the network or storage space.',
  'recording.record.noUnsentChunk': 'Nothing was recorded — draft discarded.',
  'recording.record.finalizeFailed': 'Could not submit for transcription; the draft was kept for retry.',
  'recording.record.recoverTitle': 'Unfinished recording found',
  'recording.record.recoverTranscribe': 'Transcribe this',
  'recording.record.recoverDiscard': 'Discard',
  'recording.record.level': 'Microphone level',
  'recording.record.limitSoon': 'Approaching the recording limit; stopping automatically soon.',
  'recording.mobile.playAria': 'Play',
  'recording.mobile.pauseAria': 'Pause',
  'recording.mobile.seekAria': 'Jump to this point',
  'recording.mobile.voiceprintsBtn': 'Speakers & voiceprints',
  // recording-panel desktop audit batch 2c (2026-12-15): sidebar engine pill/search/import + doc tools/speaker card + forward prompt/terms.
  'recording.list.searchPlaceholder': 'Search recordings',
  'recording.list.engineNone': 'Set up transcription',
  'recording.list.engineManage': 'Manage engines…',
  'recording.doc.termsBtn': 'Terms',
  'recording.doc.termsTitle': 'Project terms',
  'recording.doc.termsEmpty': 'No terms in this project yet.',
  'recording.doc.speakerTitle': 'Speaker',
  'forwardPicker.promptAttachHint': 'Attach a short instruction with the transcript (topics / decisions / todos); edit or remove it before sending.',
  'forwardPicker.promptDropBtn': 'Remove instructions',
  'forwardPicker.promptAddBtn': 'Attach instructions',
  'forwardPicker.termsAttached': 'Project terms attached: {n}',
  'forwardPicker.termsHeading': 'Project terms',
  'forwardPicker.sourceSpeakers': '{n} speakers',
  // Compose-face batch (2026-12-14 #4873): canvas attachment picker, BCC row on the
  // snapshot card, and the pre-send address gate. New perception.* keys only.
  'perception.addAtt': 'Add attachment',
  'perception.attUploading': 'Adding attachment: {name}...',
  'perception.attUploadFailed': '{name} could not be added ({reason}); please try again.',
  'perception.attUploadUnknown': 'unknown reason',
  'perception.attMissingPaths': 'These files are missing: {list} - remove them before sending.',
  'perception.addrInvalid': 'These addresses are not valid: {list} - fix them before sending.',
  'perception.addrEmpty': 'Add a recipient address first.',
  'perception.addrBlank': '(empty address)',
  // Panel-standard batch 1 (2026-12-15): delivery-config project switcher (switches
  // from the segmented bar to the standard single-select above 5 projects).
  'deliveryConfig.switchProject': 'Switch project',
  'deliveryConfig.searchProject': 'Search projects…',
  'deliveryConfig.noProjectMatch': 'No matching projects',
  'deliveryConfig.selectBranch': 'Select branch',
  'deliveryConfig.searchBranch': 'Search branches…',
  'deliveryConfig.noBranchMatch': 'No matching branches',
  'deliveryConfig.customValue': 'Custom…',
  'deliveryConfig.currentValueNotListed': 'Current value (not in local branches)',
  'deliveryConfig.currentBranchTag': 'Current branch',
  'deliveryConfig.customBranchPlaceholder': 'Enter branch name',
  'deliveryConfig.gateCandidates': 'Candidates',
  'deliveryConfig.gateCandidatesAria': 'Choose gate candidate',
  'deliveryConfig.searchCandidates': 'Search candidates…',
  'deliveryConfig.noGateCandidates': 'No matching candidates',
  'deliveryConfig.selectProtected': 'Select protected targets',
  'deliveryConfig.customProtectedPlaceholder': 'Exact branch or prefix ending in *, e.g. hotfix-*',
  'deliveryConfig.protectedFormatHint': 'Exact branch names or prefixes ending in * only',
  'deliveryConfig.protectedEmptyNote': 'No protected targets: every target follows the mode automatic merge',
  'deliveryConfig.addProtected': 'Add',
  'deliveryConfig.clearSelection': 'Clear',
  // bot / temp live-canvas batch (2026-12-15 · D2): session-header "live view" entry
  // (BU / CU read-only) and the temp-session display name for liveSessions rows.
  'liveSessions.tempSessionName': 'Temp session',
  'liveSessions.entryTitle': 'Session live view (BU / CU read-only)',
  'liveSessions.entryEmpty': 'No live sessions running today.',
  // #5102 device-split top pill + on-demand "view live" entry (design §2.2 / §3 / §7)
  'liveSessions.viewLabel': 'View live ({count} active)',
  'liveSessions.sheetTitle': 'Session live ({count})',
  'liveSessions.openingWatch': 'Opening live view…',
  'liveSessions.watchFailed': 'Unable to open live view',
  'liveSessions.inactive': 'Inactive',
  'liveSessions.lastFrameArchive': 'Inactive · last frame archive (not live)',
  'liveSessions.readonlyTag': 'Read-only',
  'cuWatch.tabTitle': 'CU window read-only view',
};

