(() => {
  'use strict';
  const STORAGE_KEY = 'chengc_posts';
  const DEFAULT_POSTS = [
  {
    "id": "he-yi-wei-bei",
    "title": "何以为“贝”",
    "category": "life",
    "content": "从“财、货、购、贸”到“贤、质、责、赠、赏”，一枚小小的贝壳里藏着中国人的财富哲学：器物之财之外，更有品性、担当与分享的重量。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/he-yi-wei-bei.html"
  },
  {
    "id": "xiyu-yu-haifeng",
    "title": "在细雨与海风之间",
    "category": "life",
    "content": "东亚人并非不善表达爱，只是习惯把深情化作绵长无声的细雨。农耕的守候与海洋的坦率并不对立，成熟的爱既要有长久陪伴的定力，也要有及时说出口的勇气。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/xiyu-yu-haifeng.html"
  },
  {
    "id": "shijian-zhishi-liubai",
    "title": "时间只是留白",
    "category": "life",
    "content": "“时间会治愈一切”更像一句温柔的宽慰。时间本身并无治愈的力量，真正让人走出伤痛的，是在时间里主动生出的觉醒、接纳与重建；时间递来一张白纸，执笔的始终是自己。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/shijian-zhishi-liubai.html"
  },
  {
    "id": "mingzhi-cibudayi",
    "title": "明知词不达意，依然奔赴表达",
    "category": "life",
    "content": "语言注定无法完整承载心意，可表达的意义正在于向内澄清自己、向外抵达他人、向远留出理解的缝隙。哪怕只传达七分，那份“我愿意向你敞开”的信号，本身就已抵达。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/mingzhi-cibudayi.html"
  },
  {
    "id": "zhenglong-jiangsi",
    "title": "在升温的蒸笼里，别只顾着吞咽姜丝",
    "category": "life",
    "content": "蒸笼里的螃蟹把姜丝当成自救，却在麻木中错失觉醒。人也常常用短视频、消费刺激等廉价慰藉敷衍深层焦虑；真正的清醒，是郑重对待“不舒服”，看清处境、直面根源。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/zhenglong-jiangsi.html"
  },
  {
    "id": "mingyue-ben-wusi",
    "title": "明月本无私，何必向影求",
    "category": "life",
    "content": "“独不照我”与“不独照我”之痛，都源于把自我价值拴在明月的垂青上。明月高悬而无私，成熟是在冷落时自持、在共享时坦荡，不必借月色证明自己的光芒。",
    "date": "2026/12/16",
    "builtin": true,
    "url": "posts/mingyue-ben-wusi.html"
  },
  {
    "id": "chark-web-launch",
    "title": "Chark 网页端上线：在浏览器里和 Chark 聊天",
    "category": "life",
    "content": "Chark 第一次有了能直接在浏览器里用的网页端：邮箱验证码登录，可在 1.5 / 1.4 / 1.3 三个版本间切换，某个模型服务卡住时自动换到备用供应商；聊天记录按账号存在云端，可回看或删除。目前是纯文本对话，图像、文件能力与客户端仍在推进。",
    "date": "2026/12/12",
    "builtin": true,
    "url": "posts/chark-web-launch.html"
  },
  {
    "id": "whale-chan-qq",
    "title": "把一只大肥鱼养进 QQ",
    "category": "life",
    "content": "用 AstrBot、NapCat 和 DeepSeek 给 QQ 接了一只大肥鱼：套人设、配表情包，搬上云服务器常驻，还用代码手写了一部虚拟手机给她自己玩。",
    "date": "2026/10/20",
    "builtin": true,
    "url": "posts/whale-chan-qq.html"
  },
  {
    "id": "beacon-relay",
    "title": "烽火来信：把七道逻辑题写成一封军报",
    "category": "life",
    "content": "一个不联网、不考知识的离线推理小游戏：七座烽火燧台七道纯纸上逻辑题，从五人排序到十札联合，答错收坏收据、答对点回火，全程靠枚举验证答案唯一。",
    "date": "2026/10/16",
    "builtin": true,
    "url": "posts/beacon-relay.html"
  },
  {
    "id": "ai-web-security",
    "title": "大模型“动手”之后：AI 安全与 Web 安全正在变成同一件事",
    "category": "study",
    "content": "当大模型开始替你操作网页和工具，AI 安全与 Web 安全就不再是两条平行线。这篇安全笔记整理了一篇跨层安全研究综述：间接提示注入、检索知识污染、不当输出处理与过度代理，以及防御的落点。",
    "date": "2026/10/04",
    "builtin": true,
    "url": "posts/ai-web-security.html"
  },
  {
    "id": "building-this-site",
    "title": "我的小站是这样搭的：静态页面、博客系统与发布流程",
    "category": "life",
    "content": "一个人维护的静态小站，如何组织博客、动画与作品入口，再通过本地资源打包和 GitHub Pages 发布？本文保留早期建站记录，并补充当前流程。",
    "date": "2026/10/03",
    "builtin": true,
    "url": "posts/building-this-site.html"
  },
  {
    "id": "multi-book-qa",
    "title": "我把 6 本书的知识点，做成了一个离线问答台",
    "category": "study",
    "content": "最初的本地检索问答台，现已升级为本地检索 + DeepSeek 在线回答：6 本教材、326 条知识点，提供章节引用、生成失败回退和数据去向说明。",
    "date": "2026/09/22",
    "builtin": true,
    "url": "posts/multi-book-qa.html"
  },
  {
    "id": "linux-commands",
    "title": "Linux 命令速查：增删查改，一篇讲清楚",
    "category": "study",
    "content": "整理 WSL / Linux 终端里最常用的文件操作命令，按查、增、改、删四类分类，每条都配了人话解释，附 nano 与 vi 编辑器用法。",
    "date": "2026/09/18",
    "builtin": true,
    "url": "posts/linux-commands.html"
  },
  {
    "id": "schedule-query",
    "title": "我开源了一个「空课查询系统」",
    "category": "study",
    "content": "一个纯前端的空课查询网页，支持课节多选、全天交集与值班表，选择周数、星期、课节即可查看该时段有空的干事与干部名单，MIT 开源。",
    "date": "2026/09/14",
    "builtin": true,
    "url": "posts/schedule-query.html"
  },
  {
    "id": "summer-support-teaching",
    "title": "我的“三下乡”丨岁月留夏韵，支教启新程",
    "category": "life",
    "content": "七日乡村支教里，少儿编程启蒙、红色诗歌朗诵和文艺展演串起了一段双向成长的青春记忆。",
    "date": "2026/08/13",
    "builtin": true,
    "url": "posts/summer-support-teaching.html"
  },
  {
    "id": "painting-the-countryside",
    "title": "我的“三下乡”丨以丹青妆乡野，以热爱润童心",
    "category": "life",
    "content": "从支教课堂到“和美石章”墙绘，再到雨中的文艺展演，一次乡村实践记录了陪伴、协作与成长。",
    "date": "2026/07/24",
    "builtin": true,
    "url": "posts/painting-the-countryside.html"
  },
  {
    "id": "hello-world",
    "title": "Hello World",
    "category": "life",
    "content": "你好，世界！欢迎来到 ChenC 的网站。这是我的第一篇博客，也是这个数字空间正式启程的记录。",
    "date": "2026/06/19",
    "builtin": true,
    "url": "posts/hello-world.html"
  }
];
  let currentFilter = 'all', searchQuery = '', posts = [];
  const $ = id => document.getElementById(id);
  function loadPosts() {
    try {
      const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      const local = Array.isArray(data) ? data.filter(p => p && typeof p.id === 'string' && typeof p.title === 'string' && typeof p.content === 'string' && typeof p.date === 'string' && ['study', 'life'].includes(p.category)) : [];
      // Built-in entries always retain their canonical destinations. Local records stay intact.
      const custom = local.filter(p => !DEFAULT_POSTS.some(d => d.id === p.id));
      posts = [...custom, ...DEFAULT_POSTS];
    } catch { posts = [...DEFAULT_POSTS]; }
  }
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = String(text);
    return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function destination(post) {
    if (typeof post.url !== 'string' || !post.url.trim()) return '';
    try {
      const url = new URL(post.url, location.href);
      return ['http:', 'https:', 'file:'].includes(url.protocol) ? post.url : '';
    } catch { return ''; }
  }
  function renderPosts() {
    const candidates = posts.filter(p => currentFilter === 'all' || p.category === currentFilter);
    const search = globalThis.ChenCBlogSearch;
    const shown = search ? search.find(candidates, searchQuery) : candidates.filter(p => !searchQuery || `${p.title} ${p.content}`.toLowerCase().includes(searchQuery)).sort((a,b) => String(b.date).localeCompare(String(a.date)));
    $('postCount').textContent = searchQuery ? `找到 ${shown.length} / ${posts.length} 篇` : `共 ${shown.length} 条`;
    if (!shown.length) {
      $('postsContainer').innerHTML = '<div class="empty-state"><strong>没有找到匹配记录</strong><p>换个关键词或分类试试。</p></div>';
      return;
    }
    $('postsContainer').innerHTML = shown.map(p => {
      const url = destination(p), id = escapeHtml(p.id), title = escapeHtml(p.title);
      const displayTitle = search ? search.highlight(p.title, searchQuery) : title;
      const snippet = searchQuery && search ? search.excerpt(p, searchQuery) : p.content;
      const displayContent = search ? search.highlight(snippet, searchQuery) : escapeHtml(snippet);
      const info = `<div class="post-top"><span class="post-tag tag-${p.category}">${p.category === 'study' ? '学习' : '生活'}</span><time>${escapeHtml(p.date.replaceAll('/', '.'))}</time></div><h3 class="post-title">${displayTitle}</h3><p class="post-content" id="content-${id}">${displayContent}</p>`;
      const body = url ? `<a class="post-link" href="${escapeHtml(url)}">${info}<span class="read-more">阅读全文 <span aria-hidden="true">↗</span></span></a>` : `<div class="local-post">${info}<button class="text-button" type="button" data-expand="${id}" aria-expanded="false" aria-controls="content-${id}">展开全文 ↓</button></div>`;
      return `<article class="post-card" data-post-id="${id}">${body}${p.builtin ? '' : `<div class="post-actions"><button class="delete-btn" type="button" data-delete-id="${id}" aria-label="删除《${title}》">删除</button></div>`}</article>`;
    }).join('');
  }
  document.querySelectorAll('.filter-btn').forEach(button => button.addEventListener('click', () => {
    currentFilter = button.dataset.filter;
    document.querySelectorAll('.filter-btn').forEach(b => {
      const active = b.dataset.filter === currentFilter;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    renderPosts();
  }));
  if (!globalThis.ChenCBlogSearch) $('searchInput').addEventListener('input', event => { searchQuery = event.target.value.trim().toLowerCase(); renderPosts(); });
  $('postsContainer').addEventListener('click', event => {
    const expand = event.target.closest('[data-expand]');
    if (expand) {
      const open = expand.closest('.post-card').classList.toggle('expanded');
      expand.setAttribute('aria-expanded', String(open));
      expand.textContent = open ? '收起全文 ↑' : '展开全文 ↓';
    }
    const remove = event.target.closest('[data-delete-id]');
    if (!remove || !confirm('确定要删除这条记录吗？')) return;
    const next = posts.filter(p => p.id !== remove.dataset.deleteId || p.builtin);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); posts = next; renderPosts(); }
    catch { alert('保存失败：浏览器存储不可用或空间已满。'); }
  });
  const menu = $('menuToggle'), links = $('navLinks');
  function setMenu(open) {
    links.classList.toggle('open', open);
    menu.setAttribute('aria-expanded', String(open));
    menu.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
  }
  menu.addEventListener('click', () => setMenu(!links.classList.contains('open')));
  links.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setMenu(false)));
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && links.classList.contains('open')) { setMenu(false); menu.focus(); } });
  document.addEventListener('click', event => { if (!event.target.closest('.nav-shell')) setMenu(false); });
  $('backToTop').addEventListener('click', () => scrollTo({top:0, behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'}));
  const header = document.querySelector('.site-header');
  const refreshHeader = () => header.classList.toggle('scrolled', scrollY > 40);
  addEventListener('scroll', refreshHeader, {passive:true}); refreshHeader();
  loadPosts(); renderPosts();
  globalThis.ChenCBlogSearch?.connect({getPosts: () => posts, destination, onQuery: query => { searchQuery = query; renderPosts(); }});
})();
