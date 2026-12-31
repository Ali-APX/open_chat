# Open Chat feature matrix

This matrix follows the product stages in the expansion spec. **Verified** means the listed behavior was exercised against the current app. **Partial** means the described scope is implemented. **Open** means implementation or verification is outstanding.

| Priority | Feature | Backend, UI, and persistence | Access and security | Verification and deployment |
| --- | --- | --- | --- | --- |
| Core | Accounts and sessions | Registration, profiles, theme, password changes, recovery, session revocation in MongoDB | Password hashes, origin checks, HttpOnly sessions | API and Chromium verified |
| Core | Direct messages, groups, channels | Persistent rooms and text messages, drafts, reactions, replies, edits, deletes, typing, read markers | Membership, author checks, owner-only channel posts | API and Chromium verified |
| Essential advanced | Message formatting | DOM-rendered formatting with no raw HTML, code blocks, lists, quotes, and HTTP(S) links | Text nodes and protocol checks | Chromium verified basic formatting and literal HTML |
| Essential advanced | Saved messages and pinning | Personal notes, bookmark search, jump to message, one room pin | Membership and private bookmarks, owner pinning in communities | API and Chromium verified |
| Essential advanced | Message search | Text, sender, UTC date, and file, poll or link filters in a conversation | Membership checked before search | API verified sender and poll filters |
| Essential advanced | Polls | Single and multiple choice, anonymous and public voting, revisions, deadlines, closing | Members vote; only author or room owner closes; anonymous voter lists withheld | API and Chromium verified core flow |
| Essential advanced | Media | One PNG, JPEG, or PDF per message; encrypted storage with a server key | Upload validation, quotas, authorized download | API verified; albums, voice notes, gallery and other formats open |
| Essential advanced | Organization | Chat archive, pin, mute, unread filter, and custom personal folders | Per-user preferences | Folders verified in API and browser; tags, reminders and per-chat appearance open |
| Essential advanced | Scheduling, forwarding, and expiration | Scheduled text with edits and cancellation; text forwarding | MongoDB delivery transaction rechecks access; forwarding copies text without original author metadata | API and browser coverage. Expiration, media forwarding and scheduled polls remain open |
| Essential advanced | E2EE and secret chats | Open | Requires audited protocol, device trust and verified key rotation | Server can read message content today |
| Essential advanced | Group and channel administration | Basic public/private membership and owner permissions | Limited moderation and visibility | Topics, role delegation, invitations, analytics, publishing schedules and comments open |
| Essential advanced | Notifications and PWA | Generic opt-in Web Push and public-shell offline cache | Account session revocation and no private text in push payloads | Local subscription lifecycle verified; live provider and device tests open |
| Advanced | Stories and discovery | Basic people and public room discovery only | Story audience and lifecycle enforcement open | Needs storage and device tests |
| Advanced | Voice, video, and livestreaming | Open | Consent, room isolation, and call abuse controls required | Needs signaling, TURN, media infrastructure and device tests |
| Advanced | Stickers, GIFs, and packs | Basic emoji and emoji reactions only | Pack and provider validation open | Provider configuration and tests open |
| Advanced | Events, quizzes, surveys | Basic polls only | Event attendance and quiz privacy open | Needs reminder jobs and workflow tests |
| Advanced | Bots and automation | Open | Needs scopes, quotas, revocation and tenant isolation | Needs reliable jobs and integration tests |
| Advanced | Mini Apps and integrations | Open | Needs sandboxing, capability grants and review | Needs trusted hosting and browser tests |
| Advanced | Presence, multiple accounts, privacy | Active sessions, blocking, and read and typing preferences implemented | Contact requests, location consent and account switching open | Further browser and device tests open |
| Advanced | Trust and administration | Account reports, suspension, audit history and mandatory admin MFA | Administrative session separation, single-use codes | API verified; scoped roles, escalation and configuration open |
| Optional | Business accounts, premium, monetization | Open | Billing, consent, entitlement and abuse controls required | Needs provider, webhook, and fulfillment verification |
| Core | MongoDB data layer | Native driver, transaction-dependent operations, unique indexes, import utility | Replica set required; credential and network isolation configured by operator | API and Chromium against a local replica set; production cutover needs deployment access |
| Core | Production stabilization | Container, Compose configuration, health and cutover guide | HTTPS, managed backups, database network and admin gateway required | No live production deployment verified |
