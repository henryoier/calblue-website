// A small dictionary for i18n/tests/: the same shape as i18n/zh.js, invented entries.
window.CALBLUE_ZH = {
  "text": {
    "News": "新闻",
    "Join": "加入",
    "Home": { "": "首页", ".team-role": "主场" },
    "and the": { ".source": "和" },
    "Fixture page": "测试页面",
    "Open navigation": "打开导航菜单",
    "Close navigation": "关闭导航菜单",
    "A crest": "队徽",
    "Search players": "搜索球员",
    "Hover text": "悬停文字",
    "Added later": "后来添加的",
    "Changed later": "后来修改的",
    "Tom & Jerry": "猫和老鼠",
  },
  "blocks": [
    { "en": ["Read the", "league table", "today."], "zh": ["今天就看", "积分榜", "。"] },
    { "en": ["First line", "second line."], "zh": ["第一行", "第二行。"] },
  ],
  "patterns": [
    { "match": "^In (\\d+) days$", "zh": "$1 天后" },
    { "match": "^(January|September) (\\d{1,2}), (\\d{4})$", "zh": "$3年{month:$1}月$2日" },
    { "match": "^Album: (.+)$", "zh": "相册：{t:$1}" },
    { "match": "^(20\\d{2}) ([A-Z].+)$", "zh": "$1 {t:$2}" },
  ],
  "tables": { "month": { "January": "1", "September": "9" } },
  "keep": [],
};
