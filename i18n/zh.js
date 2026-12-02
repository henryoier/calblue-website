/*
 * CalBlue in Chinese (Simplified). Read by i18n/lang.js in the browser and by scripts/check_i18n.py.
 *
 * The keys are the English text exactly as the pages and scripts write it, with runs of spaces
 * and line breaks read as one space. To change the English, change it in the page and here.
 * This file is JSON with // comments and trailing commas: keys and text in double quotes.
 *
 *   "text"      one piece of text or one aria-label, alt, title or placeholder, anywhere on the
 *               site. When the same English needs different Chinese in different places, give
 *               the Chinese by place: { "": "the usual Chinese", ".footer-links": "another" },
 *               where each place is a CSS selector for an element the text stands inside.
 *   "blocks"    an element whose pieces of text are translated together: a heading with a line
 *               break, a sentence with a link in it. "en" lists every piece of text inside the
 *               element in order; "zh" gives the Chinese for each piece. The links and line
 *               breaks stay where the page has them.
 *   "patterns"  text with a date, a name or a number in it, as a regular expression. In "zh",
 *               $1 is what the first group matched, {t:$1} is that text translated if it has an
 *               entry, and {month:$1} is that text looked up in the table "month". The first
 *               pattern that matches and changes the text is used, so the general ones come last.
 *
 * A list needs no entry of its own: "Win · Home · Abronzino Cup" (also with " • " or " | ") is
 * translated item by item, and an item with no Chinese, such as a name, stays as written.
 *   "keep"      names and terms that stay in English on purpose. scripts/check_i18n.py fails
 *               for English text that is neither translated nor listed here.
 *
 * Style: Simplified Chinese; a space between Chinese and Latin letters or digits; full-width
 * punctuation in Chinese sentences. Names of clubs, leagues and people stay as they are written.
 * The Chinese replaces the whole piece of text, with the spaces around it: where a space is
 * wanted before or after (next to a link, a name), write it into the Chinese.
 */
window.CALBLUE_ZH = {
  "text": {
    // ---- Every page: header, navigation, footer ------------------------------------------------
    "Skip to content": "跳到正文",
    "CalBlue home": "CalBlue 首页",
    "Open navigation": "打开导航菜单",
    "Close navigation": "关闭导航菜单",
    "Main navigation": "主导航",
    "News": "新闻",
    "Club": "俱乐部",
    "Teams": "球队",
    "Players": "球员",
    "Gallery": "相册",
    "Competitions": "赛事",
    "Contact": "联系我们",
    "Join CalBlue": "加入 CalBlue",
    "Schedules": "赛程",
    "NCCSF Fall": "NCCSF 秋季联赛",
    "Navigate": "导航",
    "Schedule": "赛程",
    "Connect": { "": "联结", ".footer-links": "联系" },
    "Email": "电子邮件",
    "Join the team": "加入球队",
    "Follow us": "关注我们",
    "CalBlue social media": "CalBlue 社交媒体",
    "Follow CalBlue FC on Instagram": "在 Instagram 关注 CalBlue FC",
    "Watch CalBlue on YouTube": "在 YouTube 观看 CalBlue",
    "CalBlue Soccer Club": "CalBlue 足球俱乐部",
    "Made for the Bay Area football community.": "献给湾区的足球社区。",

    // The menus script.js adds under Gallery and Competitions.
    "Latest gallery competitions": "最新相册，按赛事",
    "Current competitions": "当前赛事",
    "League · 2026": "联赛 · 2026",
    "Tournament · 2026": "锦标赛 · 2026",
    "NCCSF Tournament": "NCCSF 锦标赛",
    "UPSL California Cup": "UPSL 加州杯",
    "Complete archive": "完整存档",
    "View all galleries": "查看全部相册",
    "2026 · Current season": "2026 · 本赛季",
    "2026 · Fall season": "2026 · 秋季",
    "NCCSF Fall League": "NCCSF 秋季联赛",

    // The design picker (designs/switcher.js, designs/registry.js).
    "Choose website design": "选择网站设计",
    "Website design": "网站设计",
    "Design": "设计",
    "Design lab": "设计实验室",
    "Choose your view": "选择外观",
    "Original CalBlue": "CalBlue 原版",
    "Classic Blue": "经典蓝",
    "The existing navy-and-gold editorial design.": "现有的设计：海军蓝配金色，杂志风格。",
    "Bold stadium editorial with oversized type and sharp match graphics.": "大胆的球场风格：超大字号，锐利的比赛图形。",
    "Centered matchday presentation inspired by San Ramon FC.": "居中的比赛日版式，灵感来自 San Ramon FC。",
    "Broadcast matchday styling with electric blue and italic display type.": "转播风格的比赛日设计：电光蓝配斜体标题字。",
    "Desktop + mobile preview": "桌面与手机预览",
    "Club information": "俱乐部信息",
    "EST. 1996 · BAY AREA · SWPL PACIFIC PREMIER": "成立于 1996 · 湾区 · SWPL PACIFIC PREMIER",

    // ---- Home page -------------------------------------------------------------------------------
    "We are": "我们是",
    "View the SWPL Pacific Premier League teams directory": "查看 SWPL Pacific Premier League 球队名录",
    "Register to join us": "报名加入我们",
    "Club values": "俱乐部理念",
    "COMPETE WITH PURPOSE": "为目标而战",
    "PLAY AS ONE": "团结如一",
    "REPRESENT THE BAY": "代表湾区",

    "Latest": "最新动态",
    "Results, the next match-day poster, new photo albums and club updates, newest first.": "比赛结果、下一场比赛的海报、新相册和球队动态，最新的排在最前。",
    "Nothing published yet. Check back after the next match.": "暂时还没有内容。下一场比赛后再来看看。",
    "All club news": "全部新闻",

    "Our club": "关于球队",
    "More than ninety minutes.": "不止九十分钟。",
    "Founded in 1996, CalBlue brings together players from across the Bay Area through serious competition and a lasting sense of belonging. The best teams are built through trust, consistency, and joy.": "CalBlue 成立于 1996 年，用认真的比赛和长久的归属感，把湾区各地的球员聚在一起。最好的球队，靠的是信任、坚持和快乐。",
    "Mission": "使命",
    "CalBlue strives to represent and promote the best of Chinese-American communities in competitive soccer in the U.S. and beyond.": "CalBlue 致力于在美国乃至更大的竞技足球舞台上，代表并展现美国华人社区最好的一面。",
    "What drives us": "我们的理念",

    "CalBlue at a glance": "CalBlue 一览",
    "Where the story began": "故事从这一年开始",
    "Players, one side": "名球员，一支球队",
    "Years of CalBlue": "年的 CalBlue",
    "Love for football": "对足球的热爱",

    "The squad": "球队",
    "We welcome committed players who value good football, good teammates, and a competitive weekend.": "我们欢迎认真投入的球员：看重好的足球、好的队友，也期待有比赛的周末。",
    "11v11 football": "十一人制足球",
    "League & Cup Squad": "联赛与杯赛队",
    "Bay Area competition through the year": "全年征战湾区赛事",
    "Ask about the CalBlue first team": "咨询 CalBlue 一队",
    "Next league": "下一项联赛",
    "View schedule →": "查看赛程 →",

    "Match center": "比赛中心",
    "Next up.": "下一场。",
    "Official SWPL + NCCSF schedules": "SWPL 与 NCCSF 官方赛程",
    "Schedule data comes from the": "赛程数据来自 ",
    "official CalBlue SWPL profile ↗": "CalBlue 的 SWPL 官方主页 ↗",
    "and the": { ".schedule-source": " 和 " },
    "official 2026 NCCSF Fall League schedule ↗": "2026 NCCSF 秋季联赛官方赛程 ↗",
    ".": { ".schedule-source": "。" },
    "CalBlue competition links": "CalBlue 赛事链接",
    "Competitions:": "赛事：",
    "2026 NCCSF Fall →": "2026 NCCSF 秋季联赛 →",

    "The CalBlue way": "CalBlue 之道",
    "Our badge means something.": "队徽自有分量。",
    "Compete": "拼搏",
    "Bring intensity, preparation, and respect to every match.": "每一场比赛，都带着强度、准备和尊重上场。",
    "Build friendships that extend beyond the final whistle.": "终场哨响之后，友谊还在继续。",
    "Represent": "代表",
    "Carry the club and the Bay Area with pride.": "带着自豪，为球队和湾区而战。",

    "Selected highlights": "精选瞬间",
    "Explore all galleries": "浏览全部相册",
    "Open the SWPL season opener album against SF Glens": "打开 SWPL 揭幕战对阵 SF Glens 的相册",
    "CalBlue team before the SWPL season opener against SF Glens": "SWPL 揭幕战对阵 SF Glens 赛前的 CalBlue 全队",
    "SWPL vs SF Glens": "SWPL 对阵 SF Glens",
    "Open the Tiger match album": "打开对阵 Tiger 的比赛相册",
    "CalBlue players posing with their trophies after winning the 2026 NCCSF Cup": "赢得 2026 NCCSF 杯后，CalBlue 球员与奖杯合影",
    "Open the San Ramon FC match album": "打开对阵 San Ramon FC 的比赛相册",
    "CalBlue team before the UPSL California Cup match against San Ramon FC": "UPSL 加州杯对阵 San Ramon FC 赛前的 CalBlue 全队",

    "Join the club": "加入我们",
    "Interested in playing, arranging a friendly, or supporting the club? Send us a note and tell us how you’d like to get involved.": "想来踢球、约一场友谊赛，或者支持球队？给我们留言，说说你想怎样参与。",
    "Contact CalBlue": "联系 CalBlue",
    "We’ll get back to you through the official CalBlue mailbox.": "我们会用 CalBlue 官方邮箱回复你。",

    // ---- Home page: what swpl-schedule.js and news.js draw, and the blocks the deploy regenerates -
    "Match day": "比赛日",
    "Tomorrow": "明天",
    "TBA": "待定",
    "Kickoff TBA": "开球时间待定",
    "Fixture TBA": "对阵待定",
    "Home": "主场",
    "Away": "客场",
    "League": "联赛",
    "On deck": "接下来",
    "Upcoming matches": "近期比赛",
    "View all": "查看全部",
    "Show next five": "只看接下来五场",
    "View schedule": "查看赛程",
    "View competition schedule": "查看赛程",
    "Awaiting fixtures": "等待赛程公布",
    "Schedule pending": "赛程待定",
    "No upcoming CalBlue fixture is published yet": "目前还没有已公布的 CalBlue 比赛",
    "CalBlue fixtures": "CalBlue 赛程",
    "Check official schedule": "查看官方赛程",
    "Official feeds + SWPL preview schedule": "官方数据 + SWPL 预览赛程",
    "Official schedules temporarily unavailable": "官方赛程暂时无法获取",
    "Use the official NCCSF or SWPL link for the latest update.": "最新信息请查看 NCCSF 或 SWPL 的官方链接。",
    "Use the official SWPL link for the latest update.": "最新信息请查看 SWPL 的官方链接。",
    "Date": "日期",
    "Kickoff": "开球",
    "Venue": "场地",
    "View match center": "查看比赛中心",
    "Open full poster": "打开完整海报",
    "Open the full-size CalBlue match-day poster": "打开完整尺寸的 CalBlue 比赛日海报",
    "Home match. Save the poster, share it, and come loud.": "主场比赛。保存海报，转发出去，来现场为我们呐喊。",
    "Away day. Save the poster, share it, and travel loud.": "客场比赛。保存海报，转发出去，跟我们一起出征。",
    "Monday": "周一", "Tuesday": "周二", "Wednesday": "周三", "Thursday": "周四", "Friday": "周五",
    "Saturday": "周六", "Sunday": "周日",

    "Result": "赛果",
    "Squad": "阵容",
    "Win": "胜",
    "Draw": "平",
    "All": "全部",
    "Read more": "阅读全文",
    "See the poster": "查看海报",
    "Full results and table": "完整赛果与积分榜",
    "Open the album": "打开相册",
    "See the photos": "查看照片",
    "Meet the squad": "认识球员",
    "View on Instagram": "在 Instagram 查看",
    "Home match": "主场比赛",
    "Away match": "客场比赛",
    "Season opener": "赛季揭幕战",
    "Group stage": "小组赛",
    "Group Stage": "小组赛",
    "Third-place match": "季军赛",

    // ---- Competition pages -----------------------------------------------------------------------
    "2026 NCCSF Fall League": "2026 NCCSF 秋季联赛",
    "Pacific Division": "Pacific 赛区",
    "Fall.": "秋季联赛。",
    "CalBlue’s complete season Open Division schedule, synchronized from the official NCCSF league feed.": "CalBlue 本赛季公开组（Open Division）的完整赛程，与 NCCSF 官方数据同步。",
    "Season fixtures.": "赛季赛程。",
    "Completed games show the official final score beside each team. Kickoff times are shown in Pacific Time. Changes published by NCCSF are picked up automatically during the next site deployment.": "已结束的比赛会在两队旁显示官方终场比分。开球时间均为太平洋时间。NCCSF 发布的变更会在网站下次更新时自动同步。",
    "Loading official schedule": "正在载入官方赛程",
    "Loading fixtures…": "正在载入赛程…",
    "Updates are checked automatically.": "更新会自动检查。",
    "SWPL Pacific schedule": "SWPL Pacific 赛程",
    "Homepage match center": "首页比赛中心",
    "Official NCCSF schedule": "NCCSF 官方赛程",
    "Competition roster": "参赛名单",
    "Our squad.": "我们的阵容。",
    "Loading the official competition roster…": "正在载入官方参赛名单…",
    "All CalBlue players": "CalBlue 全部球员",
    "Official roster": "官方名单",
    "SWPL Pacific League": "SWPL Pacific 联赛",
    "CalBlue’s Pacific League and Abronzino Cup fixtures and results, synchronized from the club’s official SWPL profile.": "CalBlue 在 Pacific 联赛和 Abronzino Cup 的赛程与赛果，与球队的 SWPL 官方主页同步。",
    "SWPL Pacific League + Abronzino Cup": "SWPL Pacific 联赛 + Abronzino Cup",
    "League and Abronzino Cup fixtures are synced from SWPL’s official schedule. Cup games are highlighted separately, and completed games show the final score beside each team. Kickoff times are Pacific Time. Changes published by SWPL are picked up automatically during the next site deployment.": "联赛和 Abronzino Cup 的赛程与 SWPL 官方赛程同步。杯赛单独标出，已结束的比赛会在两队旁显示终场比分。开球时间均为太平洋时间。SWPL 发布的变更会在网站下次更新时自动同步。",
    "2026 NCCSF Fall schedule": "2026 NCCSF 秋季联赛赛程",
    "Official SWPL schedule": "SWPL 官方赛程",
    "Leagues & Tournaments": "联赛与锦标赛",
    "Follow every current CalBlue campaign from one place, with complete schedules synchronized from official competition sources.": "在这里关注 CalBlue 当前参加的每一项赛事，完整赛程与各赛事官方来源同步。",
    "Choose a schedule.": "选择赛程。",
    "The homepage keeps the next five matches concise. Each competition page carries its complete upcoming fixture list.": "首页只列出接下来的五场比赛。每个赛事页面都有完整的未赛赛程。",
    "CalBlue’s Pacific campaign, synchronized from the official club profile.": "CalBlue 的 Pacific 赛区征程，与球队官方主页同步。",
    "View full schedule": "查看完整赛程",
    "Thirteen Open Division fixtures currently published by NCCSF.": "NCCSF 目前公布了十三场公开组比赛。",
    "Tournament & league archive": "锦标赛与联赛存档",
    "More CalBlue campaigns.": "更多 CalBlue 赛事。",
    "Tournament": "锦标赛",
    "Kylin Cup roster": "Kylin Cup 名单",
    "Tournament archive": "锦标赛存档",
    "2026 NCCSF gallery": "2026 NCCSF 相册",
    "League archive": "联赛存档",

    // What competition-schedule.js and rosters.js draw.
    "NCCSF League": "NCCSF 联赛",
    "SWPL League": "SWPL 联赛",
    "Scorers as published so far": "进球者以官方已公布的为准",
    "Official details": "官方详情",
    "Final": "完场",
    "Result pending": "赛果待公布",
    "No fixtures are currently published.": "目前没有已公布的赛程。",
    "official updates take priority": "以官方更新为准",
    "Synced from the official schedule": "已与官方赛程同步",
    "The schedule is temporarily unavailable. Please use the official league link.": "赛程暂时无法获取，请使用联赛官方链接。",
    "Schedule unavailable": "赛程无法获取",
    "Official schedule temporarily unavailable": "官方赛程暂时无法获取",
    "The roster is temporarily unavailable. Visit the official roster below.": "名单暂时无法获取，请查看下方的官方名单。",
    "Goalkeeper": "门将",
    "Defender": "后卫",
    "Midfielder": "中场",
    "Forward": "前锋",

    // ---- Page not found --------------------------------------------------------------------------
    "Page not found | CalBlue": "找不到页面 | CalBlue",
    "CalBlue crest": "CalBlue 队徽",
    "OFFSIDE.": "越位。",
    "That page couldn’t be found.": "没有找到这个页面。",
    "Back to home": "返回首页",
  },

  "blocks": [
    // Home page
    { "en": ["the first community soccer club representing Chinese-Americans in the", "semi-professional USSF league", "↗", "."],
      "zh": ["首支代表美国华人征战", "美国足协（USSF）半职业联赛 ", "↗", "的社区足球俱乐部。"] },
    { "en": ["Fresh from", "the club."], "zh": ["来自球队的", "最新消息。"] },
    { "en": ["Find your place", "on the pitch."], "zh": ["在球场上，", "找到你的位置。"] },
    { "en": ["One club.", "Every match day."], "zh": ["同一支球队，", "每一个比赛日。"] },
    { "en": ["Your next team", "could be this one."], "zh": ["你的下一支球队，", "也许就在这里。"] },
    { "en": ["Match", "day."], "zh": ["比赛日", "海报。"] },
    // Competition pages
    { "en": ["Leagues &", "tournaments."], "zh": ["联赛与", "锦标赛。"] },
  ],

  "patterns": [
    // Sunday, December 6, 2026 · Saturday, November 14 · September 13, 2026 · Nov 22, 2026 · Nov 15
    { "match": "^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (January|February|March|April|May|June|July|August|September|October|November|December) (\\d{1,2}), (\\d{4})$", "zh": "$4年{month:$2}月$3日 {t:$1}" },
    { "match": "^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (January|February|March|April|May|June|July|August|September|October|November|December) (\\d{1,2})$", "zh": "{month:$2}月$3日 {t:$1}" },
    { "match": "^(January|February|March|April|May|June|July|August|September|October|November|December) (\\d{1,2}), (\\d{4})$", "zh": "$3年{month:$1}月$2日" },
    { "match": "^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\\d{1,2}), (\\d{4})$", "zh": "$3年{month:$1}月$2日" },
    { "match": "^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\\d{1,2})$", "zh": "{month:$1}月$2日" },
    // 7:30 pm PT
    { "match": "^(\\d{1,2}):(\\d{2}) ?(am|pm|AM|PM) PT$", "zh": "{halfday:$3} $1:$2 PT" },
    // Schedules checked Nov 9, 9:26 AM PST · Last checked Nov 9, 9:26 AM PST
    { "match": "^Schedules checked (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\\d{1,2}), (\\d{1,2}):(\\d{2}) (AM|PM) ([A-Z]{2,4})$", "zh": "赛程核对于 {month:$1}月$2日 {halfday:$5} $3:$4（{zone:$6}）" },
    { "match": "^Last checked (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\\d{1,2}), (\\d{1,2}):(\\d{2}) (AM|PM) ([A-Z]{2,4})$", "zh": "上次核对于 {month:$1}月$2日 {halfday:$5} $3:$4（{zone:$6}）" },
    // The match center and the upcoming list
    { "match": "^In (\\d+) days$", "zh": "$1 天后" },
    { "match": "^(\\d+) days to kickoff$", "zh": "距开球还有 $1 天" },
    { "match": "^(.+) — view (SWPL|NCCSF) schedule$", "zh": "{t:$1}，查看 $2 赛程" },
    { "match": "^(.+) — view competition schedule$", "zh": "{t:$1}，查看赛程" },
    { "match": "^(Home|Away) vs (.+)$", "zh": "{t:$1} vs $2" },
    { "match": "^View (SWPL|NCCSF) schedule$", "zh": "查看 $1 赛程" },
    { "match": "^View all (\\d+) dates$", "zh": "查看全部 $1 场" },
    { "match": "^Abronzino Cup (.+)$", "zh": "Abronzino Cup {t:$1}" },
    { "match": "^Synced from official (.+)$", "zh": "已与 $1 官方赛程同步" },
    { "match": "^Watching official (.+)$", "zh": "正在关注 $1 官方赛程" },
    { "match": "^(SWPL|NCCSF|SWPL \\+ NCCSF) unavailable$", "zh": "$1 暂不可用" },
    { "match": "^(.+) crest$", "zh": "$1 队徽" },
    // The match-day poster
    { "match": "^Match-day poster for (.+) versus (.+) on ((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]+ \\d{1,2}, \\d{4}), (.+?), (.+)$", "zh": "比赛日海报：$1 对阵 $2，{t:$3}，{t:$4}，$5" },
    { "match": "^Open the full-size match-day poster: (.+) versus (.+) on ((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]+ \\d{1,2}, \\d{4}), (.+?), (.+)$", "zh": "打开完整尺寸的比赛日海报：$1 对阵 $2，{t:$3}，{t:$4}，$5" },
    // News cards
    { "match": "^Match day: (.+)$", "zh": "比赛日：$1" },
    { "match": "^Match-day poster: (.+)$", "zh": "比赛日海报：$1" },
    { "match": "^Photos: (.+)$", "zh": "照片：$1" },
    { "match": "^Open the (.+) match album$", "zh": "打开 $1 比赛相册" },
    { "match": "^CalBlue FC against (.+)$", "zh": "CalBlue FC 对阵 $1" },
    { "match": "^Final score (\\d+) to (\\d+)$", "zh": "终场比分 $1 比 $2" },
    { "match": "^(\\d+) photos$", "zh": "$1 张照片" },
    { "match": "^(\\d+) new faces? on the (SWPL|NCCSF) roster this week$", "zh": "本周 $2 名单新增 $1 人" },
    { "match": "^Welcome (.+) and (.+), now registered for the (.+)\\.$", "zh": "欢迎 $1 和 $2，已注册参加 {t:$3}。" },
    { "match": "^Welcome (.+), now registered for the (.+)\\.$", "zh": "欢迎 $1，已注册参加 {t:$2}。" },
    { "match": "^(.+), newly registered with CalBlue FC$", "zh": "$1，新注册加入 CalBlue FC" },
    { "match": "^Instagram post by @calbluefc: (.+)$", "zh": "@calbluefc 的 Instagram 帖子：$1" },
    // Competition pages
    { "match": "^(\\d+) goals$", "zh": "$1 球" },
    { "match": "^(\\d+) upcoming$", "zh": "$1 场未赛" },
    { "match": "^(\\d+) completed$", "zh": "$1 场已赛" },
    { "match": "^(\\d+) awaiting result$", "zh": "$1 场待出赛果" },
    { "match": "^(\\d+) preview dates?$", "zh": "$1 个预览日期" },
    { "match": "^(\\d+) players listed by the competition\\. Updated (.+)\\.$", "zh": "赛事方列出 $1 名球员。更新于 {t:$2}。" },
    { "match": "^(\\d+) CalBlue players$", "zh": "$1 名 CalBlue 球员" },
    // Fall 2026
    { "match": "^(Spring|Summer|Fall|Winter) (20\\d{2})$", "zh": "$2 {season:$1}" },
    // 4 designs
    { "match": "^(\\d+) designs$", "zh": "$1 套设计" },
    // General, so last: a year before a name, an arrow after a label
    { "match": "^(20\\d{2}) ([A-Z].+)$", "zh": "$1 {t:$2}" },
    { "match": "^(.+) (→|↗)$", "zh": "{t:$1} $2" },
  ],

  "tables": {
    "month": {
      "January": "1", "February": "2", "March": "3", "April": "4", "May": "5", "June": "6", "July": "7",
      "August": "8", "September": "9", "October": "10", "November": "11", "December": "12",
      "Jan": "1", "Feb": "2", "Mar": "3", "Apr": "4", "Jun": "6", "Jul": "7", "Aug": "8", "Sep": "9",
      "Oct": "10", "Nov": "11", "Dec": "12",
    },
    "halfday": { "AM": "上午", "PM": "下午", "am": "上午", "pm": "下午" },
    "season": { "Spring": "春季", "Summer": "夏季", "Fall": "秋季", "Winter": "冬季" },
    "zone": { "PST": "太平洋时间", "PDT": "太平洋时间", "PT": "太平洋时间" },
  },

  "keep": [
    // The wordmark in the header and footer, and the club's name in the home page's opening.
    "CAL", "BLUE", "CalBlue FC,",
    // The club, leagues and competitions, by their own names.
    "CalBlue", "CalBlue FC", "SWPL", "NCCSF", "Pacific.", "SWPL Pacific Premier League", "SWPL Pacific", "SWPL Pacific →",
    "Beyond the Game", "Beyond the Game ↗", "Kylin Cup", "Abronzino Cup", "Instagram", "vs", "VS",
    // The names of the site's designs, in the design picker.
    "Codex Stadium", "Muse Pro Stadium", "Claude — Floodlight", "Codex", "MuseCode", "Claude",
  ],
};
