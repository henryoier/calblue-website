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
 *               entry, and {month:$1} is that text looked up in the table "month".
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
  ],

  "patterns": [
    // September 13, 2026
    { "match": "^(January|February|March|April|May|June|July|August|September|October|November|December) (\\d{1,2}), (\\d{4})$",
      "zh": "$3年{month:$1}月$2日" },
    // Schedules checked Nov 9, 9:26 AM PST
    { "match": "^Schedules checked (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\\d{1,2}), (\\d{1,2}):(\\d{2}) (AM|PM) ([A-Z]{2,4})$",
      "zh": "赛程核对于 {month:$1}月$2日 {halfday:$5} $3:$4（{zone:$6}）" },
    // 4 designs
    { "match": "^(\\d+) designs$", "zh": "$1 套设计" },
  ],

  "tables": {
    "month": {
      "January": "1", "February": "2", "March": "3", "April": "4", "May": "5", "June": "6", "July": "7",
      "August": "8", "September": "9", "October": "10", "November": "11", "December": "12",
      "Jan": "1", "Feb": "2", "Mar": "3", "Apr": "4", "Jun": "6", "Jul": "7", "Aug": "8", "Sep": "9",
      "Oct": "10", "Nov": "11", "Dec": "12",
    },
    "halfday": { "AM": "上午", "PM": "下午" },
    "zone": { "PST": "太平洋时间", "PDT": "太平洋时间", "PT": "太平洋时间" },
  },

  "keep": [
    // The wordmark in the header and footer, and the club's name in the home page's opening.
    "CAL", "BLUE", "CalBlue FC,",
    // Leagues and competitions, by their own names.
    "SWPL Pacific Premier League", "SWPL Pacific", "SWPL Pacific →", "Beyond the Game", "Beyond the Game ↗",
    "Kylin Cup",
    // The names of the site's designs, in the design picker.
    "Codex Stadium", "Muse Pro Stadium", "Claude — Floodlight", "Codex", "MuseCode", "Claude",
  ],
};
