/* words.js - the 30 objects, in all four languages.
 * Nothing in here is ever drawn on the child's screen except `emoji`.
 * `text` is used for speech synthesis and for the grown-ups' panel only.
 * `roman` is a reading aid for grown-ups; the child never sees it.
 * `syl` is the syllable count, used as a rough length check when we have
 * no parent recording to compare against.
 */
(function (root) {
  'use strict';

  var LANGS = [
    { id: 'en', bcp47: 'en-US', label: 'English' },
    { id: 'es', bcp47: 'es-ES', label: 'Espanol' },
    { id: 'zh', bcp47: 'zh-CN', label: 'Mandarin' },
    { id: 'ja', bcp47: 'ja-JP', label: 'Japanese' }
  ];

  /* id, emoji, hue (background wash), then one entry per language */
  var ITEMS = [
    ['dog',    '🐶',  25, ['dog',1],      ['perro',2],     ['狗',1,'gou'],                  ['いぬ',2,'inu']],
    ['cat',    '🐱', 210, ['cat',1],      ['gato',2],      ['猫',1,'mao'],                  ['ねこ',2,'neko']],
    ['ball',   '⚽',       140, ['ball',1],     ['pelota',3],    ['球',1,'qiu'],                  ['ボール',3,'booru']],
    ['apple',  '🍎',   0, ['apple',2],    ['manzana',3],   ['苹果',2,'pingguo'],        ['りんご',3,'ringo']],
    ['banana', '🍌',  48, ['banana',3],   ['platano',3],   ['香蕉',2,'xiangjiao'],      ['バナナ',3,'banana']],
    ['car',    '🚗', 355, ['car',1],      ['coche',2],     ['车',1,'che'],                  ['くるま',3,'kuruma']],
    ['sun',    '☀️',  42, ['sun',1],      ['sol',1],       ['太阳',2,'taiyang'],        ['たいよう',4,'taiyou']],
    ['moon',   '🌙', 240, ['moon',1],     ['luna',2],      ['月亮',2,'yueliang'],       ['つき',2,'tsuki']],
    ['star',   '⭐',        52, ['star',1],     ['estrella',3],  ['星星',2,'xingxing'],       ['ほし',2,'hoshi']],
    ['tree',   '🌳', 120, ['tree',1],     ['arbol',2],     ['树',1,'shu'],                  ['き',1,'ki']],
    ['flower', '🌸', 330, ['flower',2],   ['flor',1],      ['花',1,'hua'],                  ['はな',2,'hana']],
    ['fish',   '🐟', 195, ['fish',1],     ['pez',1],       ['鱼',1,'yu'],                   ['さかな',3,'sakana']],
    ['bird',   '🐦', 200, ['bird',1],     ['pajaro',3],    ['鸟',1,'niao'],                 ['とり',2,'tori']],
    ['book',   '📖',  30, ['book',1],     ['libro',2],     ['书',1,'shu'],                  ['ほん',2,'hon']],
    ['cup',    '☕',        20, ['cup',1],      ['taza',2],      ['杯子',2,'beizi'],          ['コップ',3,'koppu']],
    ['shoe',   '👟', 220, ['shoe',1],     ['zapato',3],    ['鞋子',2,'xiezi'],          ['くつ',2,'kutsu']],
    ['hat',    '🎩', 280, ['hat',1],      ['sombrero',3],  ['帽子',2,'maozi'],          ['ぼうし',3,'boushi']],
    ['house',  '🏠',  15, ['house',1],    ['casa',2],      ['房子',2,'fangzi'],         ['いえ',2,'ie']],
    ['bed',    '🛏️', 260, ['bed',1],['cama',2],      ['床',1,'chuang'],               ['ベッド',3,'beddo']],
    ['chair',  '🪑',  35, ['chair',1],    ['silla',2],     ['椅子',2,'yizi'],           ['いす',2,'isu']],
    ['milk',   '🥛', 205, ['milk',1],     ['leche',2],     ['牛奶',2,'niunai'],         ['ミルク',3,'miruku']],
    ['water',  '💧', 190, ['water',2],    ['agua',2],      ['水',1,'shui'],                 ['みず',2,'mizu']],
    ['egg',    '🥚',  45, ['egg',1],      ['huevo',2],     ['鸡蛋',2,'jidan'],          ['たまご',3,'tamago']],
    ['bread',  '🍞',  28, ['bread',1],    ['pan',1],       ['面包',2,'mianbao'],        ['パン',2,'pan']],
    ['hand',   '✋',        18, ['hand',1],     ['mano',2],      ['手',1,'shou'],                 ['て',1,'te']],
    ['eye',    '👁️', 215, ['eye',1],['ojo',2],       ['眼睛',2,'yanjing'],        ['め',1,'me']],
    ['duck',   '🦆',  55, ['duck',1],     ['pato',2],      ['鸭子',2,'yazi'],           ['あひる',3,'ahiru']],
    ['bear',   '🐻',  24, ['bear',1],     ['oso',2],       ['熊',1,'xiong'],                ['くま',2,'kuma']],
    ['train',  '🚂', 350, ['train',1],    ['tren',1],      ['火车',2,'huoche'],         ['でんしゃ',3,'densha']],
    ['boat',   '⛵',       200, ['boat',1],     ['barco',2],     ['船',1,'chuan'],                ['ふね',2,'fune']]
  ];

  function build() {
    var out = [];
    for (var i = 0; i < ITEMS.length; i++) {
      var row = ITEMS[i];
      var item = { id: row[0], emoji: row[1], hue: row[2], words: {} };
      for (var l = 0; l < LANGS.length; l++) {
        var w = row[3 + l];
        item.words[LANGS[l].id] = {
          text: w[0],
          syl: w[1],
          roman: w.length > 2 ? w[2] : w[0]
        };
      }
      out.push(item);
    }
    return out;
  }

  var items = build();
  var byId = {};
  for (var i = 0; i < items.length; i++) { byId[items[i].id] = items[i]; }

  root.Alina = root.Alina || {};
  root.Alina.Words = {
    LANGS: LANGS,
    items: items,
    count: items.length,
    get: function (id) { return byId[id]; },
    lang: function (id) {
      for (var i = 0; i < LANGS.length; i++) { if (LANGS[i].id === id) return LANGS[i]; }
      return LANGS[0];
    },
    /* stable key for a single (object, language) pair */
    key: function (itemId, langId) { return itemId + ':' + langId; },
    parseKey: function (key) {
      var bits = key.split(':');
      return { itemId: bits[0], langId: bits[1] };
    }
  };
})(this);
