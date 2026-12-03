/**
 * 평범한 대본 60개. 자동 배치(direct.ts)를 「시연용으로 규칙에 맞춰 쓴 대본」이 아닌 글로 재는 데 쓴다 — ordinary.test.ts.
 * - 처음 24개(한국어·영어·일본어 × 리뷰·브이로그·요령·돈·요리·인터뷰·동기부여·뉴스): 2026-11-15 처음 쟀을 때 9개는 제목·자막만
 *   나왔고, 숫자 설명이 깨진 문장이었다(「가격은 12만 9천 원인데 저는 만족합니다」 → 큰 숫자 「12만」, 설명 「가격은 9천 원인데 저는 만족합니다」).
 * - 2026-12-03 에 더한 36개(× 여행·언박싱·운동·강의·책·이야기·사업·건강·게임·뷰티·육아·커리어): 말하듯 쓴 긴 대본. 처음 넣었을 때
 *   틀린 숫자(1万2800円 → 「1万」, 7 to 10 days → 「7」), 깨진 설명(「도 안 돼서 숨이 차고」), 인사가 제목이 되는 것
 *   (「여러분 안녕하세요.」), 이름을 못 읽거나 잘못 읽는 것(「Dr」, 「散乱」)이 나왔다 — 고친 것은 everyday.test.ts 에 하나씩 있다.
 * 규칙을 고칠 때 이 글에 맞추려고 글을 바꾸지 않는다. 새로운 꼴의 말을 찾으면 여기에 대본을 더한다.
 */
export const ORDINARY_SCRIPTS: Record<string, string> = {
  'ko-review':
    "이 무선 이어폰 한 달 써 봤는데요. 솔직히 음질은 기대 이상이에요. 배터리는 한 번 충전하면 8시간 정도 가고요. 노이즈 캔슬링은 지하철에서도 꽤 조용해요. 다만 케이스가 좀 커서 주머니에 넣기는 불편해요. 가격은 12만 9천 원인데 저는 만족합니다.",
  'ko-vlog':
    "오늘은 아침 여섯 시에 일어났어요. 요즘 미라클 모닝 도전 중이거든요. 일어나자마자 물 한 잔 마시고 스트레칭부터 해요. 그리고 삼십 분 정도 책을 읽어요. 이렇게 하니까 하루가 훨씬 길게 느껴져요.",
  'ko-tips':
    "시험 기간에 꼭 지켜야 할 게 있어요. 먼저 계획을 너무 빡빡하게 세우지 마세요. 그다음에 오십 분 공부하고 십 분은 꼭 쉬세요. 마지막으로 잠은 최소 여섯 시간은 자야 해요.",
  'ko-money':
    "월급 300만 원 받는 직장인이 1년에 1,000만 원 모으는 방법 알려드릴게요. 월세랑 고정비로 120만 원, 생활비 80만 원, 그리고 저축은 85만 원씩 자동이체 하세요. 남는 15만 원은 비상금입니다.",
  'ko-cooking':
    "오늘은 5분 만에 만드는 계란 볶음밥이에요. 팬에 기름 두르고 파를 먼저 볶아 주세요. 계란 두 개를 풀어서 넣고 밥을 넣어요. 간장 한 스푼, 굴소스 반 스푼 넣으면 끝이에요.",
  'ko-interview':
    "안녕하세요, 카페를 운영하고 있는 이서연이라고 합니다. 회사를 그만두고 가게를 연 지 3년 됐어요. 처음 1년은 정말 힘들었는데 지금은 단골손님이 하루 200명 정도 오세요.",
  'ko-motivation':
    "성공한 사람들은 재능이 뛰어난 게 아니에요. 그냥 포기하지 않은 사람들이에요. 스티브 잡스는 이렇게 말했죠. 계속 갈망하고 우직하게 나아가라. 오늘 하루만 더 해 보세요.",
  'ko-news':
    "한국은행이 기준금리를 0.25%포인트 내렸습니다. 이로써 기준금리는 연 2.75%가 됐는데요. 대출 금리도 조금씩 내려갈 것으로 보입니다. 다만 물가는 여전히 2%대를 유지하고 있습니다.",
  'en-review':
    "So I've been using this standing desk for about three months now. Honestly, it changed how I work. The motor is quiet and it goes from sitting to standing in about ten seconds. My only complaint is the cable tray, which feels cheap. For 349 dollars, I think it's worth it.",
  'en-vlog':
    "Good morning everyone. Today I'm taking you along for a day in my life as a nurse. I start my shift at seven, so I'm up by five thirty. Coffee first, always. Then it's a twelve hour shift on the ward.",
  'en-tips':
    "If you want to learn a language faster, stop memorizing word lists. Start by listening to real conversations every day. Then try to speak, even if you make mistakes. And finally, write a few sentences before bed.",
  'en-finance':
    "Here's how I saved 10,000 dollars in one year on a normal salary. I put 20% of every paycheck into a separate account. I cut my subscriptions from 9 down to 3. And I cooked at home 5 nights a week.",
  'en-cooking':
    "This is the easiest pasta you will ever make. Boil your spaghetti in salted water. While that cooks, melt butter with garlic in a pan. Toss the pasta in, add parmesan and black pepper, and you're done.",
  'en-interview':
    "Hi, my name is Daniel Kim and I'm a product designer at a small startup. I've been designing apps for eight years. Before that I studied architecture, which is where I learned to think about people first.",
  'en-motivation':
    "Nobody is coming to save you. That sounds harsh, but it's actually freeing. As Maya Angelou said, nothing will work unless you do. So start today, even if it's small.",
  'en-news':
    "The city council voted last night to expand the bike lane network. The plan adds 40 miles of protected lanes over the next 3 years. Supporters say it will cut traffic. Critics worry about the 85 million dollar cost.",
  'ja-review':
    "このロボット掃除機を二か月使ってみました。正直、想像以上に便利です。バッテリーは一回の充電で120分くらい持ちます。音も静かで、夜でも気になりません。ただ、段差には少し弱いです。値段は39,800円でした。",
  'ja-vlog':
    "おはようございます。今日は朝六時に起きました。最近、朝活を始めたんです。まず白湯を一杯飲んで、ストレッチをします。それから三十分くらい本を読みます。",
  'ja-tips':
    "資格試験に一発で受かるコツを話します。まず、過去問から始めてください。次に、間違えた問題だけをノートにまとめます。最後に、試験の一週間前は新しいことをやらないでください。",
  'ja-money':
    "手取り25万円で年間100万円貯める方法です。家賃と固定費で11万円、生活費は6万円、貯金は毎月8万円を先に分けます。これだけで一年後には96万円になります。",
  'ja-cooking':
    "今日は五分でできる卵チャーハンを作ります。フライパンに油をひいて、ねぎを炒めます。卵を二個入れて、ご飯を加えます。しょうゆを大さじ一杯入れたら完成です。",
  'ja-interview':
    "こんにちは、パン屋を経営している田中美咲と申します。会社を辞めてお店を始めて三年になります。最初の一年は本当に大変でしたが、今は毎日200人くらいのお客さんが来てくれます。",
  'ja-motivation':
    "成功する人は才能があるわけではありません。ただ、あきらめなかった人です。イチローはこう言いました。「小さいことを積み重ねるのが、とんでもないところへ行くただひとつの道」。今日一日だけ、続けてみましょう。",
  'ja-news':
    "日本銀行は政策金利を0.25%引き上げました。これで金利は0.75%になります。住宅ローンの金利も少しずつ上がる見通しです。一方、物価の上昇率は2%台が続いています。",
  // ── 2026-12-03 에 더한 36개: 여행·언박싱·운동·강의·책·이야기·사업·건강·게임·뷰티·육아·커리어. 말하듯 쓴 긴 대본(40초쯤)이다
  'ko-travel':
    "여러분 안녕하세요. 이번에 다낭 3박 5일로 다녀왔는데요, 경비가 얼마나 들었는지 궁금해하시는 분들이 많아서 싹 정리해 봤습니다. 일단 항공권은 왕복 31만 원에 끊었고요, 숙소는 미케 비치 바로 앞에 있는 호텔인데 1박에 8만 원 정도였어요. 근데 진짜 놀란 게 식비예요. 쌀국수 한 그릇에 3천 원, 반미는 1,500원 정도라서 하루 종일 먹어도 2만 원을 못 써요. 바나힐 입장권이 5만 원대로 제일 비쌌고, 마사지는 한 시간에 1만 5천 원이었습니다. 그래서 쇼핑까지 다 합쳐서 총 78만 원 들었어요. 솔직히 제주도 가는 것보다 싸게 다녀온 것 같습니다.",
  'ko-unboxing':
    "드디어 왔습니다, 여러분. 한 달 동안 고민만 하다가 결국 질러버린 로봇청소기인데요. 내돈내산이고요, 할인받아서 54만 9천 원에 샀어요. 일단 박스가 생각보다 엄청 큽니다. 열어보면 본체가 제일 위에 있고, 그 밑에 충전 스테이션, 여분 필터 하나, 그리고 물걸레 패드가 두 장 들어 있네요. 본체를 들어봤는데 꽤 묵직해요. 근데 마감은 진짜 깔끔하게 잘 나왔어요. 저희 집이 강아지를 키워서 바닥에 털이 엄청 많거든요. 그걸 얼마나 잘 빨아들이는지 일주일 정도 써보고 솔직하게 말씀드릴게요.",
  'ko-fitness':
    "러닝 처음 시작하시는 분들이 제일 많이 하는 실수가 뭔지 아세요? 처음부터 너무 빨리 뛰는 거예요. 그러면 5분도 안 돼서 숨이 차고, 재미가 없으니까 일주일도 못 가서 그만두시거든요. 속도는 옆 사람이랑 대화가 될 정도면 충분합니다. 처음 2주는 1분 뛰고 2분 걷기, 이걸 여덟 번만 반복해 보세요. 그러면 딱 24분이에요. 일주일에 세 번만 하시면 되고, 중간에 하루씩은 꼭 쉬어 주셔야 합니다. 무릎이 아프다 싶으면 그날은 무조건 멈추세요. 이렇게 두 달만 하시면 30분을 안 쉬고 뛰는 날이 진짜 옵니다.",
  'ko-lecture':
    "자, 오늘은 관성에 대해서 배워볼 건데요. 버스를 타고 가다가 버스가 갑자기 멈추면 몸이 앞으로 쏠리죠? 그게 바로 관성 때문입니다. 관성이라는 건 물체가 원래 하던 운동을 계속하려는 성질이에요. 멈춰 있던 건 계속 멈춰 있으려고 하고, 움직이던 건 계속 움직이려고 합니다. 버스는 브레이크를 밟아서 멈췄는데, 여러분 몸은 아직 앞으로 가고 있었던 거예요. 그러면 반대로 버스가 갑자기 출발하면 어떻게 될까요? 몸은 가만히 있으려고 하니까 뒤로 넘어가겠죠. 이걸 관성의 법칙이라고 부르고요, 시험에 정말 자주 나오니까 꼭 기억해 두세요.",
  'ko-bookreview':
    "요즘 책이 손에 안 잡힌다 하시는 분들한테 제가 무조건 추천하는 소설이 있어요. 손원평 작가의 아몬드라는 책인데요. 주인공 윤재는 태어날 때부터 감정을 잘 느끼지 못하는 아이예요. 무서운 것도 모르고, 슬픈 것도 잘 몰라요. 그런 윤재 앞에 분노로 가득 찬 곤이라는 아이가 나타나면서 이야기가 시작됩니다. 저는 이걸 지하철에서 읽다가 내릴 역을 지나쳤어요. 문장이 짧고 쉬워서 정말 술술 읽히거든요. 근데 다 읽고 나면 공감한다는 게 도대체 뭘까, 이 생각이 며칠 동안 머릿속에서 안 떠나요. 평소에 책을 잘 안 읽으시는 분들도 주말 하루면 충분히 읽으실 수 있을 거예요.",
  'ko-storytime':
    "제가 대학교 때 편의점에서 야간 알바를 했었는데요, 아직도 기억나는 손님이 한 분 있어요. 매일 새벽에 오셔서 삼각김밥 하나랑 바나나우유 하나를 사 가시는 아저씨였어요. 근데 어느 날은 계산을 하시다가 갑자기 저한테 \"학생, 밥은 먹고 일해요?\" 이러시는 거예요. 그래서 제가 \"아니요, 아직이요\" 했더니 방금 계산한 삼각김밥을 그냥 저한테 주고 나가셨어요. 진짜 별거 아닌데 그날 집에 가면서 좀 울었어요. 그때 제가 자취하면서 되게 힘들 때였거든요. 그 뒤로는 그분이 오실 시간이 되면 제가 먼저 바나나우유를 꺼내 놨어요. 알바 그만두는 날 인사를 못 드린 게 아직도 좀 마음에 걸립니다.",
  'ko-business':
    "안녕하세요, 오브레드 대표 한지우입니다. 오늘은 저희 소식 두 가지를 전해 드리려고 카메라를 켰어요. 먼저 많은 분들이 기다려 주신 2호점이 드디어 성수동에 문을 엽니다. 오픈 날짜는 12월 12일 토요일이고요, 오픈 첫 주에는 매일 선착순 100분께 소금빵을 하나씩 드릴 예정이에요. 그리고 두 번째 소식은 조금 죄송한 이야기인데요. 버터랑 밀가루 값이 너무 많이 올라서, 다음 달부터 일부 메뉴 가격을 300원에서 500원 정도 올리게 됐습니다. 정말 오래 고민했는데, 재료를 바꾸는 것보다는 이게 맞다고 판단했어요. 대신 맛으로 꼭 보답하겠습니다. 항상 찾아와 주셔서 감사합니다.",
  'ko-health':
    "안녕하세요, 약사 박서진입니다. 술 마신 다음 날 머리가 깨질 것 같을 때 타이레놀부터 찾으시는 분들 많으시죠? 근데 이건 피하시는 게 좋습니다. 타이레놀의 성분인 아세트아미노펜은 간에서 분해되는데요, 간이 알코올을 처리하느라 지쳐 있는 상태에서 이 약까지 들어오면 부담이 훨씬 커져요. 그럼 뭘 먹어야 되냐고 많이 물어보시는데, 이부프로펜 계열이 그나마 낫습니다. 다만 이것도 빈속에 드시면 속이 쓰릴 수 있으니까 꼭 뭐라도 드시고 복용하세요. 위가 약하신 분들은 약보다는 물을 충분히 마시고 푹 주무시는 걸 권해 드려요. 그리고 매일 술을 세 잔 이상 드시는 분들은 진통제를 드시기 전에 꼭 약사랑 먼저 상담하세요.",
  'ko-gaming':
    "롤 티어가 안 오르는 분들, 킬 따는 것보다 훨씬 중요한 게 있습니다. 바로 CS예요. 미니언 15마리를 먹으면 대략 1킬이랑 골드가 비슷하거든요. 근데 브론즈, 실버 구간을 보면 10분에 CS 50개도 못 먹는 분들이 진짜 많아요. 그 구간에서는 10분에 70개만 먹어도 상대보다 아이템이 하나 빨리 나옵니다. 연습 방법은 간단해요. 연습 모드에 들어가서 스킬 안 쓰고 평타로만 막타 치는 걸 하루에 10분씩만 해 보세요. 처음에는 진짜 지루한데, 2주만 하면 손이 먼저 기억합니다. 싸움은 그다음이에요. 일단 돈부터 잘 벌어야 싸움도 이깁니다.",
  'ko-beauty':
    "저 쿠션 바르는 방법 하나 바꾸고 나서 화장이 진짜 달라졌거든요. 보통 퍼프에 쿠션을 듬뿍 묻혀서 얼굴 전체에 팡팡 두드리시잖아요. 그게 문제예요. 퍼프에는 한 번만 살짝 찍고, 그걸 손등에 먼저 덜어내세요. 그다음에 볼 안쪽부터 바깥쪽으로 얇게 펴 바르는 거예요. 코 옆이랑 입가는 퍼프에 남은 걸로만 톡톡 눌러 주시면 됩니다. 저는 이렇게 바꾸고 나서 오후에 수정 화장을 거의 안 해요. 아, 그리고 퍼프는 일주일에 한 번은 꼭 빨아 주세요.",
  'ko-parenting':
    "아이가 마트에서 드러누워서 울 때, 저도 예전에는 \"너 자꾸 이러면 엄마 혼자 간다\" 이렇게 말했었거든요. 근데 이게 아이한테는 진짜 무서운 말이래요. 그래서 요즘은 일단 아이를 안고 사람이 없는 쪽으로 자리를 옮겨요. 그리고 다 울 때까지 그냥 옆에서 기다려 줍니다. 좀 진정이 되면 그때 \"저 장난감이 진짜 갖고 싶었구나\" 하고 마음을 먼저 읽어 줘요. 그다음에 오늘은 사는 날이 아니라고 짧게 말해 주는 거죠. 솔직히 처음에는 주변 시선 때문에 너무 힘들었어요. 근데 한 달 정도 하니까 우는 시간이 확실히 줄더라고요. 저희 애가 지금 5살인데, 이제는 마트 가기 전에 자기가 먼저 \"오늘은 구경만 하는 날이지?\" 하고 물어봐요.",
  'ko-career':
    "이직할 때 연봉 협상, 이것만 알아도 몇백만 원이 달라집니다. 안녕하세요, 10년 차 헤드헌터 김도현입니다. 제일 많이 하시는 실수가 현재 연봉을 먼저 말해 버리는 거예요. 인사팀에서 \"지금 연봉이 어떻게 되세요?\" 하고 물어보면 대부분 그냥 솔직하게 숫자를 말씀하시거든요. 그러면 회사는 거기에 10% 정도 얹어서 제안하고 끝납니다. 그러니까 현재 연봉 말고 희망 연봉을 먼저 말씀하세요. 예를 들어서 지금 5천을 받고 있으면 6천을 부르고, 내가 맡았던 프로젝트 성과를 붙이는 겁니다. 그리고 절대로 그 자리에서 바로 수락하지 마세요. 하루만 생각해 보겠다고 해도 조건이 달라지는 경우가 진짜 많습니다.",
  'en-travel':
    "Day two in Lisbon, and my calves are already filing a complaint, because nobody tells you this city is basically one giant staircase. We skipped tram 28 this morning because the line was around the block, and honestly, walking through Alfama was the better call. We got lost twice, found this tiny bakery, and I had the best custard tart of my life for less than 2 euros. Then we climbed up to this viewpoint, and you can see everything from here, the castle, the river, all those orange rooftops. My one piece of advice, wear real shoes, because these tiles get so slippery when it rains. Okay, we're going to go find lunch, and I'm told there will be sardines.",
  'en-unboxing':
    "What's up, everybody, it's Marcus, and this showed up at my door yesterday. This is the Keylark K75, it's a 75% mechanical keyboard, and it's $89, which is kind of wild for what they're promising. So in the box, you get the keyboard, a braided USB-C cable, a keycap puller, and a little bag with three extra switches. First impression, it's heavy. Like, way heavier than I expected. The keycaps are PBT, the switches come pre-lubed, and it's hot-swappable, so you can pull them out without soldering anything. Let me plug it in and type something. Oh, that sounds really good. I want to use it for a full week before I give you a real verdict, but for under $100, I'm kind of impressed.",
  'en-fitness':
    "Stop holding your plank for three minutes. After about 30 seconds, most people's hips start to sag, the lower back takes over, and now you're just practicing bad posture. Here's what I want you to do instead. Get on your forearms, squeeze your glutes, and pull your elbows toward your toes like you're trying to drag the floor. Hold that as hard as you can for 10 seconds, rest, and do it five times. Shorter, harder, better. Try it tonight and tell me your abs aren't shaking.",
  'en-lecture':
    "All right, last time we talked about simple interest, and today we're going to see why compound interest is such a big deal. Let's say you put $1,000 into an account that earns 7% a year. After one year, you have $1,070. Nothing too exciting. But in year two, you earn 7% on the $1,070, not just on the original thousand. So your interest starts earning interest. After 10 years, you've got almost $2,000, and after 30 years, it's about $7,600, without adding a single dollar. Notice that most of that growth happens at the very end. And that's the key idea, time matters more than the amount you start with.",
  'en-bookreview':
    "I just finished Four Thousand Weeks by Oliver Burkeman, and I think it kind of broke my brain, in a good way. The title comes from the idea that if you live to about 80, you get roughly 4,000 weeks. That's it. And his whole argument is that most productivity advice is a trap, because the more efficient you get, the more stuff shows up to fill the space. You never actually get on top of everything. So instead of trying to do it all, you have to decide what you're going to neglect, on purpose. I'll be honest, the middle drags a little and gets pretty philosophical. But I've thought about this book almost every day since I put it down, and I can't say that about many books.",
  'en-storytime':
    "So I have to tell you what happened at the airport last week, because I'm still embarrassed. I get to the gate early, I've got my coffee, I'm feeling like a very organized adult. They start boarding, I walk up, I scan my boarding pass, and the machine makes this horrible beep. The gate agent looks at the screen, looks at me, and goes, \"Ma'am, this ticket is for tomorrow.\" And I said, \"No, it's not.\" It was. I had booked the wrong day, and I'd already checked out of my hotel. So I'm just standing there, holding my coffee, while the entire line pretends not to listen. Long story short, I slept on my cousin's couch that night, and I now triple check every single booking.",
  'en-business':
    "Hi everyone, I'm Priya Nair, co-founder and CEO of Loopwell, and this is our update for the third quarter. The headline is that revenue grew 42% over last quarter, and we passed 1,200 paying customers for the first time. We also closed our seed round, $3.5 million, led by Northgate Ventures. That money is going into two things, hiring engineers and opening our first office in Berlin. The team went from 9 people to 16, and we're still looking for a head of sales. It wasn't all good news, though. Churn went up to 4% in August, mostly from smaller accounts, so fixing onboarding is our top priority for the rest of the year. Thank you to everyone who's been with us since the beta.",
  'en-health':
    "Why won't your doctor just give you antibiotics for a cold? I'm Dr. Amara Okafor, I'm a family physician, and I get asked this every single week. Colds are caused by viruses, and antibiotics only work on bacteria. So taking them won't make you feel better any faster. What they can do is give you side effects, like an upset stomach, and every unnecessary course makes resistance a little more likely. Most colds clear up on their own in 7 to 10 days. Rest, fluids, and something for the fever are usually enough. But please come in if your fever lasts more than three days, if you're having trouble breathing, or if you start to feel better and then suddenly get worse.",
  'en-gaming':
    "Okay, we are back, and I want it on the record that I did not want to come into this cave. I've got half a heart, no torches, and something behind me is making a noise I really don't like. Let's just go left. Nope, that's lava, that is a lot of lava, we're going right. Oh, wait, hold on, is that diamonds? That is diamonds. Oh my gosh. Chat, do not let me do anything stupid right now. I'm going to dig around them very carefully, because if I lose these, I will actually cry. Got them. We got them, we're leaving, and we are never coming back here again.",
  'en-beauty':
    "This is the morning routine that finally stopped my skin from freaking out, and it's only four products. I start with just water, no cleanser, because washing twice a day was drying me out. Then a vitamin C serum, I'm using a 15% one, and I let that sink in while I make coffee. After that, a basic moisturizer, nothing fancy, this one's from the drugstore and it's $12. And then sunscreen, SPF 50, every single day, even when it's cloudy. That's it. I used to do a 10-step routine and my skin was honestly worse, so if you're overwhelmed, start here.",
  'en-parenting':
    "The thing that changed bedtime in our house was so small, I almost didn't try it. My son used to fight me every single night, and I'd end up saying, \"Go to bed right now,\" in a voice I'm not proud of. Then a friend told me to stop giving orders and start giving choices. So now I say, \"Do you want to walk to your room, or do you want me to carry you like a sack of potatoes?\" He picks the potatoes every time. Then it's, \"Blue pajamas or the dinosaur ones?\" He still feels like he's in charge, and I still get him into bed. It doesn't work every night, nothing does, but most nights we skip the crying and go straight to negotiating.",
  'en-career':
    "When an interviewer says, \"Tell me about yourself,\" they are not asking for your life story. I've been on the hiring side for a long time, and the answers that work all have the same shape. Start with where you are now, one or two sentences about your current role. Then go back and pick the one or two experiences that explain how you got here. And finish with why you're excited about this job specifically. Present, past, future. Keep the whole thing to a minute or two, and practice it out loud, because it always sounds different in your head. And please, don't end with, \"So, yeah, that's me.\" End with the reason you want to be in that room.",
  'ja-travel':
    "えー、今、九份に着いたんですけど、見ての通り、めちゃくちゃ雨です。 台北からバスにずっと揺られてきたので、正直ちょっと酔いました。 でも、この階段を上がっていくと提灯がずらっと並んでいて、濡れた石畳に赤い光が映って、これはこれですごくきれいなんですよね。 さっき、お店のおばちゃんに勧められて、芋のお団子が入った温かいスイーツを食べたんですけど、本当に染みました。 有名なお茶屋さんは行列がすごかったので、今回は諦めます。 晴れた景色も見たかったですけど、雨の九份も悪くないなって思いました。 このあと暗くなるまで待って、夜の写真を撮ってから台北に戻ります。",
  'ja-unboxing':
    "はい、どうも、こんにちは。 今日は、ずっと気になっていたワイヤレスイヤホンが届いたので、早速開けていきたいと思います。 お値段は1万2800円で、この価格でノイズキャンセリングが付いているのが売りなんですよね。 開けてみると、まず本体のケース、その下に充電ケーブルと、サイズ違いのイヤーピースが3種類入っています。 ケースはマットな質感で、指紋が付きにくそうなのがうれしいですね。 重さは片耳で5グラムぐらいなので、つけていてもほとんど気になりません。 バッテリーはケース込みで最大30時間持つそうです。 音質とノイキャンについては、1週間しっかり使ってから、また正直にレビューします。",
  'ja-fitness':
    "どうも、パーソナルトレーナーのケンタです。 デスクワークで肩がガチガチの方、今から1分だけ一緒に動かしていきましょう。 まず、両手を肩に置いてください。 そのまま肘で大きな円を描くように、後ろにゆっくり10回まわします。 このとき、肩甲骨を寄せるのを意識してくださいね。 はい、次は反対に、前に10回です。 最後に、両手を頭の後ろで組んで、胸を開いたまま5秒キープします。 どうですか、肩のあたりがじわっと温かくなってきませんか？ これを1時間に1回やるだけで、夕方の疲れ方が全然違ってきます。 ぜひ今日から試してみてください。",
  'ja-lecture':
    "皆さん、空ってなんで青いのか、説明できますか？ 太陽の光は白っぽく見えますが、実は赤から紫まで、いろんな色の光が混ざっています。 この光が地球の大気に入ってくると、空気の分子にぶつかって、あちこちに散らばるんですね。 これを散乱と言います。 ここで大事なのが、色によって散らばりやすさが違うということです。 波長の短い青い光は、波長の長い赤い光よりも、ずっと強く散乱されます。 なので、空のどこを見ても、散らばった青い光が目に入ってくるわけです。 だから空は青く見える、ということですね。 じゃあ夕焼けはなぜ赤いのか、これは次回までの宿題にしておきます。",
  'ja-bookreview':
    "最近読んだ中で一番元気が出た本を紹介させてください。 宮島未奈さんの、成瀬は天下を取りにいく、という小説で、本屋大賞も取った作品です。 舞台は滋賀県の大津で、主人公は成瀬あかりという、ちょっと変わった中学生の女の子なんですね。 この本、最初の一行からもうすごくて、「島崎、わたしはこの夏を西武に捧げようと思う」で始まるんですよ。 これだけで、あ、この子は只者じゃないなって分かるじゃないですか。 成瀬は周りの目を全く気にしないで、やりたいことをただ真っ直ぐやっていくんです。 読み終わったあと、自分ももうちょっと好きに生きていいのかなって思えました。 普段あまり小説を読まない方にも、すごくおすすめです。",
  'ja-storytime':
    "この前、人生で初めて終電で寝過ごした話をさせてください。 その日は会社の飲み会で、まあまあ飲んでいたんですよね。 で、電車に乗って、たまたま座れたのがよくなかったです。 気づいたら駅員さんに肩を叩かれていて、「お客さん、終点ですよ」って言われました。 降りてみたら全く知らない駅で、周りは真っ暗で、コンビニすらないんですよ。 タクシー乗り場にも一台も止まっていなくて、本気で泣きそうになりました。 結局、妻に電話して、「ごめん、迎えに来てくれない？」ってお願いしたんですけど、しばらく無言でした。 帰りの車の中でも、一言も喋ってくれなかったです。 皆さん、終電では絶対に座らないでください。",
  'ja-business':
    "会社を辞めて自分のコーヒー屋を始めてから、今日でちょうど1年になりました。 ここまで続けてこられたのは、通ってくださる皆さんのおかげです。 本当にありがとうございます。 正直に言うと、最初の3ヶ月はずっと赤字で、貯金が減っていくのが怖くて眠れない日もありました。 流れが変わったのは、豆のオンライン販売を始めてからです。 今は売上の4割がオンラインで、先月は初めて月の売上が200万円を超えました。 で、2年目の目標なんですけど、春までにスタッフを1人採用して、定休日を週2日にしたいと思っています。 自分が倒れたら終わりなので、長く続けられる形を作るのが一番の課題です。 これからもどうぞよろしくお願いします。",
  'ja-health':
    "こんにちは、内科医の高橋です。 健康診断で血圧が高めだと言われた方に、まずやってほしいのが、家での血圧測定です。 病院で測ると緊張して高く出てしまう方が、実はとても多いんですね。 測るタイミングは、朝と夜の1日2回です。 朝は起きてから1時間以内、トイレを済ませて、朝ごはんを食べる前に測ってください。 椅子に座って1、2分ゆっくりしてから測るのがポイントです。 そして、数字は必ずノートかアプリに記録しておきましょう。 家で測った血圧が、上が135以上、または下が85以上の日が続くようなら、一度受診をおすすめします。 1回の数字で一喜一憂しないで、まずは2週間続けてみてください。",
  'ja-gaming':
    "どうも、ユウトです。 えー、色違い厳選を始めて、今日で6日目になります。 確率は4096分の1なんですけど、今のところ3200回ぐらいリセットしていて、まだ出ていません。 正直、昨日の夜はもうやめようかなって思ったんですけど、今日もやっていきます。 はい、じゃあ今日の1回目。 違いますね、次いきましょう。 あれ、ちょっと待ってください、今、光りませんでした？ うわ、出た、本当に出ました。 皆さん、6日間お付き合いいただいて、ありがとうございました。",
  'ja-beauty':
    "今日は、この冬に買って本当によかった服を紹介していきます。 まずはこのグレーのニットなんですけど、ユニクロで3990円でした。 チクチクしないし、家で洗えるので、もう週に3回は着ています。 私は身長が158cmで、いつもはMなんですけど、これはあえてLにしました。 ちょっとゆるっと着たほうが今っぽくてかわいいんですよね。 で、下に合わせているこの黒のパンツは、もう3年ぐらい履いているお気に入りです。 全身シンプルなんですけど、サイズ感を変えるだけで結構雰囲気が変わるので、ぜひ試してみてください。",
  'ja-parenting':
    "うちの娘は今2歳なんですけど、最近は何をするにも「自分で」って言うんですよね。 靴を履くのも、ボタンを留めるのも、エレベーターのボタンを押すのも、全部自分でです。 朝の忙しい時間にこれをやられると、正直、こっちは泣きそうになります。 前は待てなくて、つい手を出してしまって、そのたびに大泣きされていました。 でも保育園の先生に、やりたい気持ちが育っている証拠ですよ、と言われて、ちょっと考え方が変わったんです。 今は、いつもより15分早く起きて、その15分は娘の自分でタイムにしています。 靴が左右逆でも、もうそのまま出かけます。 完璧じゃなくていいやって思えたら、朝がだいぶ楽になりました。",
  'ja-career':
    "会社を辞めると決めたとき、一番悩むのが上司への切り出し方だと思います。 まず大前提として、最初に伝える相手は必ず直属の上司です。 同僚や先輩に先に話してしまうと、噂で伝わって一気に気まずくなります。 タイミングは、辞めたい日の1ヶ月半から2ヶ月前が目安です。 声をかけるときは、「少しお時間いただけますか」と言って、必ず個室で話してください。 ここで大事なのは、相談ではなく報告として伝えることです。 「辞めようか迷っていて」と言うと、引き止められて話が長引きます。 「退職させていただきたいと考えています」と、決めたこととしてはっきり伝えましょう。 理由は細かく話す必要はなくて、前向きな一言で十分です。",
}
