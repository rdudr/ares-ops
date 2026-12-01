// Energy Ledger: reads electricity bills in the browser. Text PDFs are read directly; photographs and
// scanned PDFs go through OCR. The label matching below is Report Studio's (src/p15_bills.js), kept word for
// word so both read a bill the same way (the Ledger adds kVARh and TOU discount units); only the loading differs: pdf.js and PaddleOCR are served
// by the Console itself (public/vendor/ocr and public/vendor/paddle), so bills never leave the Console for a CDN and it works
// under the Console's security policy. OCR is an assistant: every figure is checked by a person.
const num = v => { const n = v === null || v === undefined || v === '' ? NaN : parseFloat(String(v).replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const loadImg = url => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('That picture could not be opened.')); i.src = url; });
const fileToDataUrl = file => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('That file could not be read.')); r.readAsDataURL(file); });

var BILL_FIELDS = [
  /* The nine yellow cells of the workbook - what the report actually needs. */
  { k:'month',        t:'Billing month',     type:'text', yellow:true },
  { k:'kwh',          t:'Total units consumed', unit:'kWh', yellow:true },
  { k:'net',          t:'Total bill amount', unit:'₹', yellow:true },
  { k:'pf',           t:'Power factor',      unit:'', yellow:true },
  { k:'actualMD',     t:'Actual maximum demand', unit:'kVA', yellow:true },
  { k:'energyRate',   t:'Energy charge rate', unit:'₹/kWh', yellow:true, derived:'energy charge ÷ units' },
  { k:'fppaRate',     t:'FPPA rate',         unit:'₹/kWh', yellow:true, derived:'fuel surcharge ÷ units' },
  { k:'todNight',     t:'Night units',       unit:'kWh', yellow:true },
  { k:'todPeak',      t:'TOU units',         unit:'kWh', yellow:true },
  { k:'touDiscount',  t:'TOU / ToD discount', unit:'\u20b9', yellow:true },
  { k:'touDiscUnits', t:'TOU discount units', unit:'kWh' },
  { k:'kvarh',        t:'Reactive energy',   unit:'kVARh' },
  /* Also read, for the tariff header and for cross-checking the computed columns. */
  { k:'contract',     t:'Contract demand',   unit:'kVA' },
  { k:'totConsBilled',t:'Total consumption charge', unit:'₹' },
  { k:'billingDemand',t:'Billing demand (as billed)', unit:'kVA' },
  { k:'kvah',         t:'Apparent energy',   unit:'kVAh' },
  { k:'energyCharge', t:'Energy charge (as billed)', unit:'₹' },
  { k:'demandCharge', t:'Demand charge (as billed)', unit:'₹' },
  { k:'fuelSurcharge',t:'Fuel surcharge (as billed)', unit:'₹' },
  { k:'duty',         t:'Electricity duty (as billed)', unit:'₹' },
  { k:'rebate',       t:'Rebate / discount', unit:'₹' },
  { k:'other',        t:'Other charges',     unit:'₹' }
];

/* The two rates are rarely printed as such; a bill prints the charge. When
   the charge and the units were both found, the rate follows, and is marked
   as derived so the checker knows it was not read off the page. */
function addDerivedRateHits(hits){
  if (!hits) return hits;
  var kwh = hits.kwh && num(hits.kwh.value);
  if (kwh){
    if (!hits.energyRate && hits.energyCharge && num(hits.energyCharge.value) !== null)
      hits.energyRate = { value:+(num(hits.energyCharge.value) / kwh).toFixed(2), via:'derived', line:'energy charge ' + hits.energyCharge.value + ' ÷ ' + kwh + ' kWh', note:'Derived, not printed' };
    if (!hits.fppaRate && hits.fuelSurcharge && num(hits.fuelSurcharge.value) !== null)
      hits.fppaRate = { value:+(num(hits.fuelSurcharge.value) / kwh).toFixed(2), via:'derived', line:'fuel surcharge ' + hits.fuelSurcharge.value + ' ÷ ' + kwh + ' kWh', note:'Derived, not printed' };
  }
  return hits;
}

/* Label aliases, longest and most specific first: "billing demand" must be
   tried before "demand", or every bill reports its contract demand as its
   billing demand. Drawn from DGVCL, UGVCL, MGVCL, PGVCL, Torrent and Adani
   layouts, which is most of what a Gujarat plant will hand over. */
var BILL_PATTERNS = [
  ['billingDemand', ['billing demand','billable demand','demand billed','chargeable demand','b\\.?d\\.?']],
  ['contract',      ['contract demand','contracted demand','sanctioned demand','sanctioned load','contract load','c\\.?d\\.?']],
  ['actualMD',      ['maximum demand recorded','recorded maximum demand','actual maximum demand',
                     'maximum demand','max\\.? demand','recorded demand','actual demand','m\\.?d\\.?']],
  ['kvarh',         ['total kvarh','reactive energy','kvarh']],
  ['kvah',          ['total kvah','kvah consumed','kvah consumption','apparent energy','kvah']],
  ['kwh',           ['total units consumed','units consumed','net units','total consumption',
                     'energy consumed','kwh consumed','consumption in kwh','total kwh','units','kwh']],
  ['pf',            ['average power factor','avg\\.? power factor','power factor','p\\.?f\\.?']],
  ['energyCharge',  ['energy charge','energy charges']],
  ['demandCharge',  ['demand charge','demand charges']],
  ['fuelSurcharge', ['fpppa','fppa','fuel price and power purchase','fuel surcharge',
                     'fuel cost adjustment','fuel price adjustment','f\\.?c\\.?a\\.?']],
  ['duty',          ['electricity duty','govt\\.? duty','government duty','duty']],
  /* Without this the charge lines never add up to the net, and the check
     cries wolf on every bill - which is worse than not checking at all,
     because a warning that is always on gets ignored when it is real. */
  ['other',         ['other charges','other charge','miscellaneous charges','misc\\.? charges','other amount']],
  ['rebate',        ['prompt payment rebate','rebate','discount']],
  ['net',           ['current month\'?s bill','net amount payable','amount payable','net payable','total amount payable',
                     'bill amount','net bill amount','grand total','total payable','net amount']],
  ['todNight',      ['tod night','night hours','off peak units','zone c','night units','tod-3','tod 3']],
  ['touDiscUnits',  ['tou disc unit','tod disc unit','solar hour units','solar units','discount units','concession units']],
  ['todPeak',       ['tod peak','peak hours','peak units','peak period','tou units','tod units','zone b','tod-2','tod 2']],
  /* The money the ToD clock gives back. Printed as a rebate, a discount or
     a credit depending on the DISCOM, and always as a negative line in the
     charges - the sign is taken off it, the column is a discount. */
  ['touDiscount',   ['tod rebate','tod discount','tod credit','tou rebate','tou discount',
                     'time of day rebate','time of day discount','tod concession','night rebate']]
];

var MONTH_WORDS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];

/* Indian digit grouping, currency marks and stray spaces inside numbers all
   have to go before parseFloat sees anything. "1,23,456.78" is one number. */
function billNum(raw){
  if (raw === null || raw === undefined) return null;
  var s = String(raw).replace(/[₹$]/g,'').replace(/,/g,'').replace(/\s+/g,'');
  var m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  var v = parseFloat(m[0]);
  return isFinite(v) ? v : null;
}

/* OCR confuses a small, predictable set of shapes. Inside something that is
   otherwise a number, O is a zero and l is a one - never the other way round,
   which is why this only runs on tokens that are already mostly digits. */
function deOcr(t){
  var s = String(t);
  var digits = (s.match(/\d/g) || []).length;
  if (!digits || digits < s.replace(/[^0-9A-Za-z]/g,'').length * 0.5) return s;
  return s.replace(/[Oo]/g,'0').replace(/[lI|]/g,'1').replace(/[S]/g,'5')
          .replace(/[B]/g,'8').replace(/[Zz]/g,'2').replace(/[·•]/g,'.');
}
function isNumberish(t){
  return /^[₹Rs.\s]*[-+]?[\d,]*\d(?:\.\d+)?\s*(?:kva|kvah|kwh|kw|rs|inr)?\.?$/i.test(String(t).trim());
}

/* ===================================================================
   GEOMETRIC EXTRACTION

   The first version of this joined everything on a line into a string and
   searched the string. That works on a one-column bill and falls apart on
   the real ones, where "Billing Demand" sits in column two and its value in
   column five with three unrelated numbers in between, or where the label is
   a heading above its own column of figures.

   So extraction works on TOKENS WITH POSITIONS instead: find the words that
   spell the label, then take the nearest number to its RIGHT on the same
   line, and only if there is none, the nearest number directly BELOW it.
   Same rule a person uses when they read a bill.
   =================================================================== */

/* Tokens -> lines, by vertical overlap rather than exact y, because OCR
   baselines wobble and PDF text runs are positioned per-glyph-run. */
function groupLines(tokens){
  var ts = tokens.slice().sort(function(p,q){ return (p.y - q.y) || (p.x - q.x); });
  var lines = [], cur = null;
  ts.forEach(function(t){
    if (cur && Math.abs(t.y - cur.y) <= Math.max(4, t.h * 0.6)){
      cur.tokens.push(t);
      cur.y = (cur.y * (cur.tokens.length - 1) + t.y) / cur.tokens.length;
    } else {
      cur = { y:t.y, tokens:[t] };
      lines.push(cur);
    }
  });
  lines.forEach(function(l){ l.tokens.sort(function(p,q){ return p.x - q.x; }); });
  return lines;
}

/* Does this run of tokens, joined, match the alias? Returns the run's extent
   so the value hunt knows where the label ends. */
function matchLabel(line, alias){
  var re = new RegExp('^' + alias + '$', 'i');
  var loose = new RegExp(alias, 'i');
  /* The readers sometimes lose the space between words ("TotalUnits Consumed"). Without this, a
     several-word label is missed and a later, shorter alias ("units") takes another row's figure. */
  var tight = / /.test(alias) ? new RegExp('^' + alias.replace(/ /g, '') + '$', 'i') : null;
  for (var i = 0; i < line.tokens.length; i++){
    var words = '';
    for (var j = i; j < Math.min(i + 7, line.tokens.length); j++){
      words += (j > i ? ' ' : '') + line.tokens[j].t;
      var clean = words.replace(/[:.–—-]+$/,'').trim();
      if (re.test(clean) || (words.length > 5 && loose.test(clean) && re.test(clean.replace(/\s+/g,' '))) || (tight && tight.test(clean.replace(/\s+/g,''))))
        return { from:i, to:j, x1:line.tokens[j].x + line.tokens[j].w };
    }
  }
  return null;
}

/* Every label, of every field, that appears on this line - so the hunt for a
   value can be bounded by where the NEXT label starts. Two labels on one row
   is common ("Billing Demand 680 kVA    Demand Charge Rs 2,61,800") and
   without this bound the first label swallows the second one's figure. */
function labelsOnLine(line){
  var found = [];
  BILL_PATTERNS.forEach(function(pat){
    for (var a = 0; a < pat[1].length; a++){
      var m = matchLabel(line, pat[1][a]);
      if (m){ found.push({ field:pat[0], alias:pat[1][a], from:m.from, to:m.to }); break; }
    }
  });
  found.sort(function(p, q){ return p.from - q.from; });
  return found;
}

function extractFromTokens(tokens){
  var hits = {};
  if (!tokens || !tokens.length) return hits;
  var lines = groupLines(tokens);
  var lineLabels = lines.map(labelsOnLine);

  BILL_PATTERNS.forEach(function(pat){
    var field = pat[0];
    for (var a = 0; a < pat[1].length && hits[field] === undefined; a++){
      var alias = pat[1][a];
      for (var li = 0; li < lines.length && hits[field] === undefined; li++){
        var hit = matchLabel(lines[li], alias);
        if (!hit) continue;

        /* The value sits between the end of this label and the start of the
           next one on the same row. */
        var stop = lines[li].tokens.length;
        lineLabels[li].forEach(function(L){ if (L.from > hit.to && L.from < stop) stop = L.from; });

        /* Take the LAST number in that span, not the first.

           A bill is a table. "Energy Charge | 5.15 | 18,91,172.70" puts the
           RATE first and the AMOUNT last, and "Maximum Demand | 1.0 | 612.40"
           puts the meter multiplier before the reading. Taking the first
           number after the label reads the rate as the charge and the
           multiplier as the demand - which is exactly what it did, silently,
           on six of sixteen fields. On a simple two-column bill the first and
           last number are the same token, so this rule is right for both. */
        var val = null, via = 'row';
        for (var k = stop - 1; k > hit.to; k--){
          var tk = lines[li].tokens[k];
          var cleaned = deOcr(tk.t);
          if (!isNumberish(cleaned)) continue;
          val = billNum(cleaned); break;
        }

        /* Nothing on the row: try the column directly beneath the label. */
        if (val === null){
          via = 'below';
          var lx = lines[li].tokens[hit.from].x;
          for (var m = li + 1; m < Math.min(li + 3, lines.length) && val === null; m++){
            for (var n = lines[m].tokens.length - 1; n >= 0; n--){
              var t2 = lines[m].tokens[n];
              if (Math.abs(t2.x - lx) > 90) continue;
              if (!isNumberish(deOcr(t2.t))) continue;
              val = billNum(deOcr(t2.t)); break;
            }
          }
        }
        if (val === null) continue;
        hits[field] = { value:val, via:via,
          line: lines[li].tokens.map(function(t){ return t.t; }).join(' ').slice(0,120) };
      }
    }
  });

  var all = tokens.map(function(t){ return t.t; }).join(' ');
  var mm = all.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s\-\/']*((?:19|20)?\d{2})\b/i);
  if (mm){
    var nm = mm[1][0].toUpperCase() + mm[1].slice(1,3).toLowerCase();
    hits.month = { value: nm + ' ' + (mm[2].length === 4 ? mm[2].slice(2) : mm[2]),
                   line: mm[0], via:'month name' };
  }
  /* Some DISCOMs (JDVVNL and others outside Gujarat) print the month as a number: "Billing Month
     202505". Only taken next to such a label, so a reading or an account number is never a month. */
  if (!hits.month){
    var ym = all.match(/\b(?:billing|bill)\s*month\b[^0-9]{0,40}(20\d{2})(0[1-9]|1[0-2])\b/i);
    if (ym) hits.month = { value: MONTH_WORDS[+ym[2] - 1].replace(/^./, function(c){ return c.toUpperCase(); }) + ' ' + ym[1].slice(2), line: ym[0], via:'month number' };
  }
  if (hits.pf && hits.pf.value > 1.2){
    hits.pf.value = hits.pf.value > 10 ? hits.pf.value / 1000 : hits.pf.value / 100;
    hits.pf.note = 'read as a percentage and converted';
  }
  return hits;
}

/* Plain text, when that is all there is: each line becomes one token row so
   the same geometric rules still apply, just with a single coarse column. */
function tokensFromText(text){
  var out = [];
  String(text || '').split(/\r?\n/).forEach(function(line, i){
    var x = 0;
    line.trim().split(/\s+/).forEach(function(w){
      if (!w) return;
      out.push({ t:w, x:x, y:i * 12, w:w.length * 5.2, h:10 });
      x += w.length * 5.2 + 5;
    });
  });
  return out;
}
function extractBill(textOrTokens){
  if (!textOrTokens) return {};
  if (typeof textOrTokens === 'string') return extractFromTokens(tokensFromText(textOrTokens));
  return extractFromTokens(textOrTokens);
}


/* ---- ingestion ---------------------------------------------------- */
/* Twelve months may arrive as one twelve-page PDF, as twelve separate PDFs,
   or as twelve photographs. A DISCOM bill is also often three pages itself -
   the summary, the detail, the terms - and that is the case this used to get
   wrong: every page became a bill of its own, so pages two and three of one
   bill landed on the same month and overwrote the page that carried the
   figures. Pages are therefore grouped into bills first (see groupBillPages)
   and each bill is handed over once, carrying all of its pages. */
function ingestBillPdf(file, onPage){
  return ensurePdfJs().then(function(pdfjs){
    return readFileBuffer(file).then(function(buf){
      return pdfjs.getDocument({ data:new Uint8Array(buf) }).promise;
    });
  }).then(function(doc){
    var chain = Promise.resolve(), got = [];
    for (var p = 1; p <= doc.numPages; p++){
      (function(p){
        chain = chain.then(function(){
          return doc.getPage(p).then(function(page){
            return Promise.all([page.getTextContent(), pictureCover(page)]).then(function(got2){
              var tc = got2[0], cover = got2[1];
              var vp = page.getViewport({ scale:1 });
              /* Keep every run's POSITION, not just its characters. pdf.js
                 hands back reading order with no line breaks; the extractor
                 needs x and y to tell which number belongs to which label on
                 a multi-column bill. PDF y grows upward, so it is flipped. */
              var tokens = [], runs = [];
              tc.items.forEach(function(it){
                if (!it.str || !it.str.trim()) return;
                var x = it.transform[4], y = vp.height - it.transform[5];
                var h = Math.abs(it.height || it.transform[3]) || 10;
                /* The whole run as well: Torrent prints its headings letter-spaced
                   ("C O N T R A C T  D E M A N D"), which word tokens break into letters. */
                runs.push({ s:it.str.trim(), x:x, y:y, w:it.width || 0 });
                var parts = it.str.trim().split(/\s+/);
                parts.forEach(function(w, i){
                  var wd = (it.width || w.length * h * 0.5) / parts.length;
                  tokens.push({ t:w, x:x + i * wd, y:y, w:wd, h:h });
                });
              });
              var text = groupLines(tokens).map(function(l){
                return l.tokens.map(function(t){ return t.t; }).join(' '); }).join('\n');
              /* About 2,000 px down the page: small print stays readable when the
                 figures are checked side by side with it, and a year of bills is
                 still only a few megabytes. */
              var scale = Math.min(3, 2000 / Math.max(vp.width, vp.height));
              var v2 = page.getViewport({ scale:scale });
              var cv = document.createElement('canvas');
              cv.width = Math.round(v2.width); cv.height = Math.round(v2.height);
              /* A page that is one picture covering it is a scan, whatever text sits on it: that text
                 is the copier's own OCR (UGVCL bills scanned on a Canon read "Uttar Gujaral Vij
                 Company l-td"), and trusting it gave wrong figures and kept the bill from the
                 picture reader. Its picture is read like any other scan. */
              var layer = text.replace(/\s/g,'').length > 60 && cover < 0.7;
              return page.render({ canvasContext:cv.getContext('2d'), viewport:v2, intent:'print' }).promise
                .then(function(){
                  var item = { no:p, height:vp.height,
                               img:{ dataUrl:cv.toDataURL('image/jpeg', 0.78), w:cv.width, h:cv.height },
                               text:text, tokens:tokens, runs:runs, textLayer:layer, scanned:cover >= 0.7 };
                  got.push(item);
                  if (layer) return;
                  /* A scan: small print needs about 3,400 px down the page to read. */
                  var v3 = page.getViewport({ scale:3400 / Math.max(vp.width, vp.height) });
                  var big = document.createElement('canvas');
                  big.width = Math.round(v3.width); big.height = Math.round(v3.height);
                  return page.render({ canvasContext:big.getContext('2d'), viewport:v3, intent:'print' }).promise.then(function(){
                    item.sharp = big.toDataURL('image/jpeg', 0.92);
                    big.width = big.height = 0;
                  });
                });
            });
          });
        });
      })(p);
    }
    return chain.then(function(){
      groupBillPages(got).forEach(function(bill){
        bill.src = file.name + (got.length > 1 ? ' p' + bill.pages.map(function(x){ return x.no; }).join(',') : '');
        onPage(bill);
      });
    });
  });
}

/* How much of a page its largest picture covers (0 to 1), from the page's drawing operations: the
   current transform is followed through save / restore / transform to each image painted. */
function pictureCover(page){
  var O = window.pdfjsLib && window.pdfjsLib.OPS;
  if (!O) return Promise.resolve(0);
  var vp = page.getViewport({ scale:1 }), area = vp.width * vp.height;
  var paints = [O.paintImageXObject, O.paintInlineImageXObject, O.paintImageXObjectRepeat, O.paintJpegXObject].filter(function(x){ return x !== undefined; });
  return page.getOperatorList().then(function(ol){
    var m = [1, 0, 0, 1, 0, 0], stack = [], best = 0;
    for (var i = 0; i < ol.fnArray.length; i++){
      var fn = ol.fnArray[i], a = ol.argsArray[i];
      if (fn === O.save) stack.push(m.slice());
      else if (fn === O.restore) m = stack.pop() || m;
      else if (fn === O.transform) m = [a[0]*m[0] + a[1]*m[2], a[0]*m[1] + a[1]*m[3], a[2]*m[0] + a[3]*m[2], a[2]*m[1] + a[3]*m[3], a[4]*m[0] + a[5]*m[2] + m[4], a[4]*m[1] + a[5]*m[3] + m[5]];
      else if (paints.indexOf(fn) >= 0){
        var c = Math.abs(m[0]*m[3] - m[1]*m[2]) / area; // the unit square an image is drawn into, transformed
        if (c > best) best = c;
      }
    }
    return Math.min(1, best);
  }).catch(function(){ return 0; });
}

/* Which pages belong to the same bill.

   Two things say "this page opens a new bill": a billing month different
   from the one the bill in hand carries, or - when no month could be read
   anywhere - a page that repeats the pair of figures that identify a bill
   (units consumed AND amount payable) when the bill in hand already has
   them. Everything else is a continuation sheet, and continuation sheets
   are where the tariff detail usually lives, so they are kept.

   A twelve-page PDF of twelve bills still splits into twelve: each page
   names its own month. A three-page bill stays one bill: its pages two and
   three name the same month, or no month at all. */
function groupBillPages(pages){
  var bills = [], cur = null;
  pages.forEach(function(pg){
    var hits = extractBill(pg.tokens && pg.tokens.length ? pg.tokens : pg.text);
    pg.month = hits.month ? String(hits.month.value) : '';
    pg.strong = !!(hits.kwh && hits.net);
    /* How much of a bill this page carries, so the picture shown for the
       bill is the page an engineer would check the figures against. */
    pg.score = ['kwh','net','pf','actualMD','energyCharge','demandCharge','todNight','todPeak']
                 .reduce(function(n, k){ return n + (hits[k] ? 1 : 0); }, 0);
    var fresh = !cur
      || (pg.month && cur.month && pg.month.toLowerCase() !== cur.month.toLowerCase())
      || (!pg.month && !cur.month && pg.strong && cur.strong);
    if (fresh){ cur = { pages:[], month:pg.month, strong:pg.strong }; bills.push(cur); }
    else if (pg.month && !cur.month) cur.month = pg.month;
    cur.strong = cur.strong || pg.strong;
    cur.pages.push(pg);
  });
  return bills.map(mergeBillPages);
}
/* One bill out of its pages: the text of all of them, the tokens of all of
   them with each page pushed down below the last so a line on page two can
   never be read as the continuation of a line on page one, and the picture
   of whichever page carries most of the figures. */
function mergeBillPages(bill){
  var pages = bill.pages, tokens = [], runs = [], offset = 0, best = pages[0];
  pages.forEach(function(pg){
    (pg.tokens || []).forEach(function(t){
      tokens.push({ t:t.t, x:t.x, y:t.y + offset, w:t.w, h:t.h });
    });
    (pg.runs || []).forEach(function(r){
      runs.push({ s:r.s, x:r.x, y:r.y + offset, w:r.w, page:pg.no });
    });
    offset += (pg.height || 1000) + 40;
    if (pg.score > best.score) best = pg;
  });
  return {
    img: best.img, text: pages.map(function(p){ return p.text; }).join('\n'),
    tokens: tokens, runs: runs, textLayer: pages.some(function(p){ return p.textLayer; }),
    pages: pages.map(function(p){ return { no:p.no, img:p.img, sharp:p.sharp }; }),
    mainPage: best.no
  };
}

/* Turns the picture a quarter at a time; bills photographed sideways are common. */
function turned(img, quarter){
  var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height, swap = quarter % 2 === 1;
  var cv = document.createElement('canvas');
  cv.width = swap ? h : w; cv.height = swap ? w : h;
  var cx = cv.getContext('2d');
  cx.translate(cv.width / 2, cv.height / 2);
  cx.rotate(quarter * Math.PI / 2);
  cx.drawImage(img, -w / 2, -h / 2);
  return cv;
}
// ---------- loading the readers, from the Console ----------
const BASE = '/vendor/ocr/';
const loaded = {};
const script = name => (loaded[name] ||= new Promise((res, rej) => {
  const s = document.createElement('script');
  s.src = BASE + name; s.onload = res;
  s.onerror = () => { delete loaded[name]; rej(new Error('The bill reader could not be loaded.')); };
  document.head.append(s);
}));
function readFileBuffer(file) { return file.arrayBuffer(); }
async function ensurePdfJs() {
  await script('pdf.min.js');
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = BASE + 'pdf.worker.min.js';
  return { getDocument: o => window.pdfjsLib.getDocument({ ...o, isEvalSupported: false, disableFontFace: true }) };
}

// ---------- PaddleOCR (PP-OCRv6 small, tools/paddle-worker.js), the only reader for photos and scans ----------
// It finds and reads text lines well on photographed, shadowed or dense table bills. It runs in workers
// from /vendor/paddle/ (models and runtime are on the Console, about 55 MB, downloaded once and then
// cached). If it cannot start in a browser, photos and scans are not read there: the bill is typed in.
//
// One reader works on one processor core and takes about forty seconds for a dense HT bill page, almost
// all of it reading the page's two to three hundred lines one by one. So several readers run side by
// side (one per spare core, see readerLanes), and each page is cut into horizontal bands that are read
// at the same time and put back together: one bill comes back in a fraction of the time, and a dozen
// bills keep every reader busy.
const PADDLE_MODEL = 'v6';
let paddleBroken = false, paddleSeq = 0;
/** How many readers run side by side: one per core, one core left for the page, at most six. */
export function readerLanes() {
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 8; // GB, rounded down by the browser and never above 8
  return Math.max(1, Math.min(6, cores - 1, Math.floor(mem * 0.75)));
}
const pool = { workers: [], queue: [], size: 1 };
function spawnPaddle() {
  const me = { w: new Worker('/vendor/paddle/paddle-worker.js', { type: 'module' }), job: null, warm: false };
  const settle = (ok, v) => {
    const j = me.job;
    if (!j) return;
    me.job = null; clearTimeout(j.timer);
    if (ok) j.res(v); else j.rej(v);
    pump();
  };
  me.w.onmessage = ({ data }) => {
    if (!me.job || data.id !== me.job.id) return;
    if (data.progress) { me.job.onProgress?.(data.progress); return; }
    if (data.ok) { me.warm = true; settle(true, data); } else settle(false, new Error(data.error || 'PaddleOCR could not read this page.'));
  };
  me.w.onerror = e => {
    e.preventDefault?.();
    paddleBroken = true; // the worker itself would not start: this browser cannot run it
    settle(false, new Error('PaddleOCR could not start in this browser.'));
    dropPaddle(me); failPaddleQueue('PaddleOCR could not start in this browser.');
  };
  pool.workers.push(me);
  return me;
}
function dropPaddle(me) { me.w.terminate(); pool.workers = pool.workers.filter(x => x !== me); }
function failPaddleQueue(msg) { for (const j of pool.queue.splice(0)) { j.image.close?.(); j.rej(new Error(msg)); } }
function pump() {
  while (pool.queue.length) {
    let me = pool.workers.find(x => !x.job);
    if (!me && pool.workers.length < pool.size && !paddleBroken) me = spawnPaddle();
    if (!me) return;
    const j = pool.queue.shift();
    me.job = j;
    // A reader's first band also loads the models: give it time. A band takes seconds after that, so a
    // reader that goes quiet is stopped and its band handed back as failed rather than waited on.
    j.timer = setTimeout(() => {
      if (me.job !== j) return;
      me.job = null; dropPaddle(me);
      j.rej(new Error('PaddleOCR took too long.'));
      pump();
    }, me.warm ? 150_000 : 300_000);
    me.w.postMessage({ id: j.id, image: j.image, model: j.model }, [j.image]);
  }
}
const paddleRun = (image, model, onProgress) => new Promise((res, rej) => {
  if (paddleBroken) { image.close?.(); rej(new Error('PaddleOCR is not available.')); return; }
  pool.queue.push({ id: ++paddleSeq, image, model, onProgress, res, rej });
  pump();
});
function stopPaddle() {
  failPaddleQueue('stopped');
  for (const me of [...pool.workers]) {
    if (me.job) { clearTimeout(me.job.timer); me.job.rej(new Error('stopped')); me.job = null; }
    dropPaddle(me);
  }
}
const paddleWarm = () => pool.workers.some(x => x.warm);
/* PaddleOCR often reads the small commas of Indian digit grouping as points: "Rs.2.072.657.60",
   "405.069kVAh". A figure with two or more points keeps only its last one as the decimal point, and an
   energy figure (kWh, kVAh, kVARh: never printed to three decimals on a bill) with three digits after
   its only point has its grouping comma back. Power factor (0.984) and kVA (666.7) are left alone. */
function fixGroupingPoints(text) {
  return text
    // "2.072.657 60": the paise read as a separate word after a grouped figure
    .replace(/(?<!\d)(\d{1,3}(?:[.,]\d{2,3})*[.,]\d{3}) (\d{2})(?![\d.,])/g, '$1.$2')
    .replace(/\d{1,3}(?:\.\d{2,3})+\.\d{1,2}(?!\d)/g, m => { const i = m.lastIndexOf('.'); return m.slice(0, i).replace(/\./g, '') + m.slice(i); })
    .replace(/\d{1,3}(?:\.\d{3}){2,}(?![\d.])/g, m => m.replace(/\./g, ''))
    .replace(/(?<![\d.])(\d{1,3})\.(\d{3})(?=\s*(?:kwh|kvah|kvarh|units?)\b)/gi, '$1$2');
}
/* PaddleOCR reads whole lines; the label rules work on words with positions. Each line is cut into its
   words, each placed along the line in proportion to where its characters sit. */
function linesToTokens(lines) {
  const out = [];
  for (const l of lines) {
    const text = fixGroupingPoints(String(l.text)).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const [x0, y0, x1, y1] = l.box, per = (x1 - x0) / text.length;
    let at = 0;
    for (const word of text.split(' ')) {
      const i = text.indexOf(word, at); at = i + word.length;
      out.push({ t: word, x: x0 + i * per, y: y0, w: Math.max(1, word.length * per), h: y1 - y0, conf: Math.round((l.score || 0) * 100) });
    }
  }
  return out;
}
/* The bands a page is cut into: no more than there are readers, each at least about 1,100 px tall, each
   overlapping the next by more than a line's height. A line belongs to the band its middle falls in, so
   a line on a cut is read whole by one band and never twice. */
function paddleBands(W, H) {
  const n = Math.max(1, Math.min(pool.size, 4, Math.round(H / Math.max(W * 0.45, 1100))));
  const ov = Math.max(90, Math.round(H * 0.03)), step = H / n, out = [];
  for (let i = 0; i < n; i++) {
    const own0 = Math.round(i * step), own1 = i === n - 1 ? H + 1 : Math.round((i + 1) * step);
    out.push({ own0, own1, y0: Math.max(0, own0 - ov), y1: Math.min(H, own1 + ov) });
  }
  return out;
}
async function paddleOnce(dataUrl, status, opts = {}) {
  const img = await loadImg(dataUrl);
  const src = opts.quarter ? turned(img, opts.quarter) : img;
  const W = src.naturalWidth || src.width, H = src.naturalHeight || src.height;
  status(paddleWarm() ? (opts.say || 'Reading with PaddleOCR…') : 'Starting PaddleOCR (the first time it downloads about 55 MB)…');
  const t0 = performance.now();
  const bands = paddleBands(W, H);
  const reads = await Promise.all(bands.map(async b => {
    const bitmap = await createImageBitmap(src, 0, b.y0, W, b.y1 - b.y0);
    return paddleRun(bitmap, opts.model || PADDLE_MODEL, stage => { if (stage === 'reading') status(opts.say || 'Reading with PaddleOCR…'); });
  }));
  // The worker levels a tilted photo by turning each box about the middle of the band it was given, by
  // the tilt it found in that band. Bands of one page can find different tilts (one a little turned,
  // the next level), and then a table's rows no longer meet at the cut. So each box's middle is turned
  // back to where it was printed, and the whole page is levelled by one tilt: the one most lines agree on.
  const tilts = reads.map((r, i) => ({ t: r.tilt || 0, n: r.lines.length })).sort((a, b) => a.t - b.t);
  let half = tilts.reduce((s, x) => s + x.n, 0) / 2, common = 0;
  for (const x of tilts) { half -= x.n; if (half <= 0) { common = x.t; break; } }
  const turn = (x, y, cx, cy, deg) => { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]; };
  const parts = bands.map((b, i) => {
    const out = reads[i], bh = b.y1 - b.y0;
    return out.lines.map(l => {
      const w = l.box[2] - l.box[0], h = l.box[3] - l.box[1];
      // the middle as printed (page coordinates), then levelled about the page's middle by the common tilt
      let [mx, my] = turn((l.box[0] + l.box[2]) / 2, (l.box[1] + l.box[3]) / 2, W / 2, bh / 2, out.tilt || 0);
      my += b.y0;
      const own = my >= b.own0 && my < b.own1;
      [mx, my] = turn(mx, my, W / 2, H / 2, -common);
      return { ...l, own, box: [mx - w / 2, my - h / 2, mx + w / 2, my + h / 2] };
    }).filter(l => l.own);
  });
  const lines = parts.flat().sort((a, b) => (a.box[1] - b.box[1]) || (a.box[0] - b.box[0]));
  const conf = lines.length ? lines.reduce((s, l) => s + (l.score || 0), 0) / lines.length : 0;
  return { text: lines.map(l => fixGroupingPoints(l.text)).join('\n'), tokens: linesToTokens(lines), width: W, engine: 'paddle', ms: Math.round(performance.now() - t0), lineCount: lines.length, conf };
}
/* How much of a bill was found. Figures count double: words alone can be a tariff notice or an advert. */
const FIGURES = ['kwh', 'net', 'pf', 'actualMD', 'energyCharge', 'demandCharge', 'contract', 'billingDemand', 'todPeak', 'fuelSurcharge', 'duty'];
/*
 * The GVCL HT bill is one printed form: a grid with each heading above its figure. Scanned headings
 * read badly (Tarrif, MOnth's, boxes cut through words) while the figures read well, so this goes by
 * row and column. Rows are found from words that survive; columns are shares of the page width.
 * Figures printed in several places are cross-checked, and what can be worked out is:
 *   units     the value seen most often (KWH row, Diff*MF, A.Total Units, Energy and Fuel lines)
 *   PF        kWh / kVAh, cut to three places, when the PF cell cannot be read
 *   net       total consumption charge + duty, the bill's own "Current Month's Bill"
 */
const COL = { a: 0.102, kwh: 0.220, c: 0.301, d: 0.367, md: 0.430, pf: 0.452, e: 0.422, bd: 0.528, f: 0.513, g: 0.586, h: 0.665, last: 0.803 };
const asNumber = raw => {
  const c = String(raw).replace(/^[^\dA-Za-z.-]+|[^\dA-Za-z.]+$/g, '').replace(/[oO]/g, '0').replace(/[lIi|]/g, '1').replace(/[sS]/g, '5').replace(/B/g, '8').replace(/,/g, '');
  return /\d/.test(raw) && /^-?\d*\.?\d+$/.test(c) ? c : null; // at least one real digit: a stray | is not a 1
};
function rowsOf(tokens) {
  const list = [...tokens].sort((a, b) => a.y - b.y), rows = [];
  for (const q of list) {
    const last = rows[rows.length - 1];
    if (last && q.y - last.y < Math.max(q.h, 14) * 0.7) last.items.push(q);
    else rows.push({ y: q.y, items: [q] });
  }
  return rows;
}
/*
 * Where the form's columns sit on this page. The shares below were measured on PGVCL scans; a DGVCL
 * photo, or a scan with a wide margin, has the same form narrower or shifted. The left-hand labels
 * (Supp Voltage, Meter No, Current R, Electricity Duty) and the last column's headings (Bank Guarantee,
 * Outstanding Arrears) are found on the page, and every share is moved and stretched to fit them.
 */
/* The Summary of Charges heading, or, when a pen has struck it through, the "Tot Consumption Charge"
   label at the foot of Calculation of Charges just above it (its own place on the form). */
const TOT_CONS_SHARE = 0.7521;
function summaryMark(tokens, width) {
  const s = tokens.find(q => /^summary/i.test(q.t));
  if (s) return { y: s.y, share: null, token: s };
  const t = tokens.find(q => /^consumption$/i.test(q.t) && q.x / width < 0.25 && tokens.some(o => /^tot$/i.test(o.t) && Math.abs(o.y - q.y) < 25 && o.x < q.x));
  return t ? { y: t.y, share: TOT_CONS_SHARE, token: t } : null;
}
const FORM_LEFT = 0.102, FORM_RIGHT = 0.745;
const LEFT_LABEL = /^(supp|meter|current|previous|difference|diff|electricity|consumer|energy|fuel|night|tou|gt|ehv|pf|1st|2nd|next|excess|tot|delayed|old|enhanced)/i;
/* A photo taken at an angle makes the form a trapezoid, so each edge is a straight line down the page:
   the left from the labels of the first column, the right from the last column's headings. */
function formFit(tokens, width) {
  const same = share => share;
  const line = pts => {
    if (!pts.length) return null;
    const med = pts.map(p => p[1]).sort((a, b) => a - b)[pts.length >> 1];
    const ok = pts.filter(p => Math.abs(p[1] - med) < 0.03);
    if (ok.length < 3) return () => med;
    const my = ok.reduce((t, p) => t + p[0], 0) / ok.length, mx = ok.reduce((t, p) => t + p[1], 0) / ok.length;
    const vy = ok.reduce((t, p) => t + (p[0] - my) ** 2, 0);
    const b = vy ? ok.reduce((t, p) => t + (p[0] - my) * (p[1] - mx), 0) / vy : 0;
    return y => mx + b * (y - my);
  };
  // the leftmost label of each printed row
  const left = rowsOf(tokens).map(r => r.items.filter(q => q.x / width < 0.25).sort((a, b) => a.x - b.x)[0])
    .filter(q => q && LEFT_LABEL.test(q.t)).map(q => [q.y, q.x / width]);
  const right = tokens.filter(q => /^(bank|outstanding)/i.test(q.t) && q.x / width > 0.5).map(q => [q.y, q.x / width]);
  const L = line(left), R = line(right);
  if (!L || !R) return same;
  const ym = left.concat(right).reduce((t, p) => t + p[0], 0) / (left.length + right.length);
  const k = (R(ym) - L(ym)) / (FORM_RIGHT - FORM_LEFT);
  if (k < 0.7 || k > 1.3 || Math.abs(L(ym) - FORM_LEFT) > 0.12) return same;
  // A form where it was measured is left alone: the cells are cut close to their borders, and a shift
  // of two pixels from a fitted line can put a border inside the cut.
  const ys = left.concat(right).map(p => p[0]), top = Math.min(...ys), bottom = Math.max(...ys);
  if ([top, ym, bottom].every(y => Math.abs(L(y) - FORM_LEFT) < 0.006 && Math.abs(R(y) - FORM_RIGHT) < 0.006)) return same;
  return (share, y = ym) => { const l = L(y), r = R(y); return l + (share - FORM_LEFT) * (r - l) / (FORM_RIGHT - FORM_LEFT); };
}
function formHits(tokens, width) {
  if (!tokens || tokens.length < 60 || !width) return {};
  const text = tokens.map(q => q.t).join(' ').toLowerCase();
  const mark = summaryMark(tokens, width);
  if (!mark || !/(vij company|ht bill|calculation)/.test(text)) return {};
  const rows = rowsOf(tokens), fit = formFit(tokens, width);
  const at = (row, share, tol = 0.04) => {
    let best = null;
    for (const q of row.items) {
      const n = asNumber(q.t), d = Math.abs(q.x / width - fit(share, row.y));
      if (n !== null && n.replace(/\D/g, '').length >= 1 && d < tol && (!best || d < best.d)) best = { n, d };
    }
    return best ? best.n : null;
  };
  const numbersIn = row => row.items.filter(q => { const n = asNumber(q.t); return n && n.replace(/\D/g, '').length >= 3; }).length;
  const find = re => rows.findIndex(r => r.items.some(q => re.test(q.t)));
  const after = (i, ok, span = 7) => (i < 0 ? [] : rows.slice(i + 1, i + 1 + span).filter(ok));
  const amount = v => { if (v === null) return null; const n = parseFloat(v); return v.includes('.') ? n : n / 100; };
  const out = {};
  const put = (k, value, via = 'grid') => { if (value !== null && Number.isFinite(value)) out[k] = { value, line: k, via }; };

  // Summary of charges: the charges row, then the duty and bill row.
  const money = after(rows.findIndex(r => r.items.includes(mark.token)), r => numbersIn(r) >= 3, mark.share ? 11 : 9);
  let totCons = null, duty = null;
  if (money[0]) {
    put('demandCharge', amount(at(money[0], COL.a)));
    put('energyCharge', amount(at(money[0], COL.kwh)));
    put('fuelSurcharge', amount(at(money[0], COL.c)));
    totCons = amount(at(money[0], COL.last));
  }
  if (money[1]) { duty = amount(at(money[1], COL.a)); put('duty', duty); }
  if (totCons !== null && duty !== null) put('net', totCons + duty, 'derived');
  else if (money[1]) put('net', amount(at(money[1], COL.h)));

  // Consumer row: contract, 85 %, actual demand, billing demand. It has many digits and no words.
  const head = find(/^.?consumer$/i);
  const top = after(head, r => at(r, COL.c) !== null && at(r, COL.bd) !== null, 5)[0];
  if (top) {
    const cd = parseFloat(at(top, COL.c)), md = parseFloat(at(top, COL.md, 0.03)), bd = parseFloat(at(top, COL.bd));
    // a contract of 10000 scans as 110000 beside its cell border
    if (Number.isFinite(cd)) put('contract', cd % 100000 === 10000 ? 10000 : cd);
    if (Number.isFinite(md)) put('actualMD', md);
    if (Number.isFinite(bd)) put('billingDemand', bd);
  }
  // Units: seen in several places; the commonest is right.
  const seen = new Map();
  const count = v => { if (v && v.length >= 5) seen.set(v, (seen.get(v) || 0) + 1); };
  const supp = after(find(/^supp/i), r => at(r, COL.kwh) !== null, 3)[0];
  let kvah = null, pf = null;
  if (supp) {
    count(at(supp, COL.kwh)); kvah = parseFloat(at(supp, COL.c));
    const raw = supp.items.map(q => q.t).find(q => /^[^\d]*\.?9\d\d?$/.test(q));
    if (raw) pf = parseFloat(`0.${raw.replace(/\D/g, '')}`);
  }
  for (const r of rows) for (const q of r.items) { const n = asNumber(q.t); if (n && /^\d{6,8}$/.test(n)) count(n); }
  // The rows that print the month's units beside their label: Energy Charges, Fuel charge and GT Charges
  // (units, rate, amount) and Diff*MF (units to half a unit). A plant of a few hundred kVA uses five-digit
  // units, which the six-to-eight-digit count above never sees, so these are counted from four digits.
  for (const r of rows) {
    const lab = r.items.filter(q => q.x / width < 0.25 && /^(energy|fuel|gt|diff)/i.test(q.t)).sort((a, b) => a.x - b.x)[0];
    if (!lab) continue;
    const first = r.items.filter(q => q.x > lab.x + 4).sort((a, b) => a.x - b.x).map(q => asNumber(q.t)).find(n => n && /^\d{4,8}(\.\d)?$/.test(n));
    if (first) { const v = String(Math.round(parseFloat(first))); seen.set(v, (seen.get(v) || 0) + 1); }
  }
  const units = [...seen].sort((a, b) => b[1] - a[1])[0];
  if (units && units[1] >= 2) put('kwh', parseFloat(units[0]));
  if (Number.isFinite(kvah) && kvah > 0) put('kvah', kvah);
  if (pf === null && out.kwh && kvah > 0 && out.kwh.value <= kvah) pf = Math.floor((out.kwh.value / kvah) * 1000) / 1000;
  if (pf !== null && pf > 0 && pf <= 1) put('pf', pf, 'derived');
  // A.Total Units row: night units in the second column, ToU in the third (a line lower on some scans).
  const totals = find(/total$/i) >= 0 ? rows.findIndex(r => r.items.some(q => /c\.?tou/i.test(q.t))) : -1;
  const below = after(totals, r => numbersIn(r) >= 1, 3);
  for (const r of below) {
    if (!out.todNight && at(r, COL.kwh)) put('todNight', parseFloat(at(r, COL.kwh)));
    if (!out.todPeak && at(r, COL.c)) put('todPeak', parseFloat(at(r, COL.c)));
  }
  return out;
}
/*
 * The form's figures sit in fixed cells, so each is cut out and read alone as digits, which is far
 * more reliable than reading the page. Cells are [left, right, row] as shares of the page; rows are
 * fitted to each scan from two printed headings, because a scan sits a little higher or lower.
 */
const CELLS = {
  contract: [0.300, 0.368, 0.172], actualMD: [0.447, 0.528, 0.172], billingDemand: [0.527, 0.592, 0.172],
  kwh: [0.217, 0.303, 0.2025], kvah: [0.300, 0.368, 0.2025], pf: [0.447, 0.528, 0.2025],
  todNight: [0.217, 0.303, 0.402], todPeak: [0.300, 0.368, 0.402],
  demandCharge: [0.098, 0.220, 0.836], energyCharge: [0.217, 0.303, 0.836], fuelSurcharge: [0.300, 0.368, 0.836],
  totCons: [0.795, 0.885, 0.836], duty: [0.098, 0.220, 0.884], net: [0.660, 0.745, 0.884], consumerNo: [0.098, 0.217, 0.172],
  // the Electricity Duty box: up to three lines of kWh, charges, rate and amount
  ...Object.fromEntries([0.551, 0.5667, 0.5815].flatMap((row, i) => [
    [`edKwh${i + 1}`, [0.525, 0.588, row]], [`edCharge${i + 1}`, [0.584, 0.665, row]], [`edRate${i + 1}`, [0.661, 0.744, row]], [`edAmt${i + 1}`, [0.740, 0.800, row]],
  ])),
};
const ANCHOR = { consumption: 0.3537, summary: 0.7862 };
const rateOf = list => {
  const v = commonest((list || []).map(s => s.replace(/^0?\./, '')).filter(s => /^\d{1,2}$/.test(s)));
  return v ? parseFloat(`0.${v}`) : null;
};
/** The reading to believe: two that agree, else the fullest. Money prefers a proper two-decimal figure. */
const commonest = list => { const n = new Map(); for (const v of list) n.set(v, (n.get(v) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0]?.[0] || ''; };
const pickWhole = (list, ok = () => true) => commonest((list || []).map(v => v.replace(/\.$/, '').replace(/\.00$/, '')).filter(v => /^\d+$/.test(v) && ok(+v)));
const pickMoney = list => {
  const good = (list || []).filter(v => /^\d{3,}\.\d\d$/.test(v));
  if (good.length) return commonest(good.sort((a, b) => b.length - a.length).filter((v, _, a) => v.length === a[0].length));
  return commonest((list || []).filter(v => /^\d{5,}$/.test(v)));
};
/** What the cells say, as hits. Money has two decimals even if the point was missed. */
/** What the cells say, as hits. Money has two decimals even if the point was missed. */
function cellHits(cells, base, tokens = [], width = 0) {
  const out = { ...base };
  // A crop can lose a figure's first digit. If the page holds the same figure with one more digit in
  // front, that is the figure.
  const pageNumbers = tokens.map(q => asNumber(q.t)).filter(Boolean).map(v => v.replace(/\.$/, ''));
  // A crop can also pick up a stray first digit from the cell's border, or misread the first digit
  // (1468676 for 2468676). A long figure the page holds that differs from the crop's only there is the
  // figure: the page reads whole lines, and two such near-twins on one bill do not happen.
  const whole = v => {
    if (!v) return v;
    const bare = v.replace(/\./g, '');
    if (pageNumbers.some(p => p.replace(/\./g, '') === bare)) return v;
    const digits = p => p.replace(/\./g, '');
    const full = pageNumbers.find(p => { const d = digits(p); return d.length === bare.length + 1 && d.endsWith(bare); })
      ?? pageNumbers.find(p => { const d = digits(p); return d.length >= 6 && d.length === bare.length - 1 && bare.endsWith(d); })
      ?? pageNumbers.find(p => { const d = digits(p); return d.length >= 7 && d.length === bare.length && d[0] !== bare[0] && d.slice(1) === bare.slice(1); });
    return full ?? v;
  };
  const put = (k, value, via = 'grid') => { if (value !== null && value !== undefined && Number.isFinite(value) && value > 0) out[k] = { value, line: k, via }; };
  const number = v => (v && /\d/.test(v) ? parseFloat(whole(v)) : null);
  const money = v => { if (!v) return null; const w = whole(v), n = parseFloat(w); return Number.isFinite(n) ? (w.includes('.') ? n : n / 100) : null; };
  // The contract is never far from the demand billed: 85 % of it is the least billed, and a demand far
  // above it is rare. A reading out of that range lost a digit ("500" for 1500).
  const bd = number(pickWhole(cells.billingDemand, v => v >= 50));
  const ref = bd || number(pickWhole(cells.actualMD, v => v >= 50)) || base.billingDemand?.value || base.actualMD?.value;
  const contract = number(pickWhole(cells.contract, v => v >= 50 && (!ref || (v >= ref * 0.6 && v <= ref * 3))));
  put('contract', contract); put('billingDemand', bd);
  put('actualMD', number(pickWhole(cells.actualMD, v => v >= 50 && (!contract || v < contract * 2))));
  // kWh is printed in several places: a cell far from the page's figure lost a digit.
  const pageKwh = base.kwh?.value, near = v => !pageKwh || (v > pageKwh * 0.98 && v < pageKwh * 1.02);
  put('kwh', number(pickWhole(cells.kwh, near)) ?? pageKwh ?? null);
  // Energy charge over units is always a tariff rate: a wrong kWh shows at once, and a lost first digit can be put back.
  const clean = (a, b) => { const q = a / b; return Math.abs(q - Math.round(q * 100) / 100) < 2e-4; }; // a rate in whole paise
  const tariff = (charge, units) => charge / units >= 2.5 && charge / units <= 7 && clean(charge, units);
  let energyNow = money(pickMoney(cells.energyCharge)) ?? base.energyCharge?.value;
  // A crop that lost digits ("15776" for 2785776) is no tariff on the units; the page's own reading of
  // the Energy Charges line is, and only one figure on a bill is units times a whole-paise rate.
  if (pageKwh && energyNow && !tariff(energyNow, pageKwh)) {
    const onPage = pageNumbers.map(Number).filter(v => v >= 1000 && tariff(v, pageKwh));
    if (onPage.length && onPage.every(v => v === onPage[0])) { energyNow = onPage[0]; cells.energyCharge = [onPage[0].toFixed(2)]; }
  }
  const fits = v => !energyNow || tariff(energyNow, v);
  if (energyNow && !(out.kwh && fits(out.kwh.value))) {
    // Tariff rates run in steps of 5 paise and metered units are whole, so the charge names the units.
    // Only a figure that agrees with what was read: several rates can divide a charge cleanly, and a
    // wrong kWh is worse than an empty box.
    const seen = out.kwh?.value, tail = seen ? String(Math.round(seen)).slice(1) : '';
    const guess = seen ? Array.from({ length: 91 }, (_, i) => 2.5 + i * 0.05).map(r => energyNow / r)
      .filter(k => Math.abs(k - Math.round(k)) < 0.02 && Math.round(k) % 10 === 0)
      .find(k => (tail.length >= 4 && String(Math.round(k)).endsWith(tail)) || Math.abs(k - seen) < seen * 0.01) : null;
    if (guess) put('kwh', Math.round(guess), 'derived'); else delete out.kwh;
  }
  const kwh = out.kwh?.value;
  const kvah = number(pickWhole(cells.kvah, v => !kwh || (v >= kwh && v < kwh * 1.3)));
  put('kvah', kvah ?? base.kvah?.value ?? null);
  const pfRead = pickWhole((cells.pf || []).map(v => v.replace(/^0?\./, '')), v => v >= 500 && v <= 1000);
  if (pfRead) put('pf', parseFloat(`0.${pfRead.slice(-3)}`));
  else if (kwh && out.kvah) put('pf', Math.floor((kwh / out.kvah.value) * 1000) / 1000, 'derived');
  const part = v => !kwh || v < kwh;
  put('todNight', number(pickWhole(cells.todNight, part))); put('todPeak', number(pickWhole(cells.todPeak, part)));
  put('demandCharge', money(pickMoney(cells.demandCharge))); put('energyCharge', money(pickMoney(cells.energyCharge))); put('fuelSurcharge', money(pickMoney(cells.fuelSurcharge)));
  put('duty', money(pickMoney(cells.duty)));
  // A fuel rate is whole paise too, so a lost first digit of the surcharge shows.
  if (kwh && out.fuelSurcharge && !clean(out.fuelSurcharge.value, kwh)) {
    const mid = String(Math.round(out.fuelSurcharge.value)), fixed = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => +`${d}${mid}`).find(v => clean(v, kwh));
    if (fixed) put('fuelSurcharge', fixed);
  }
  // Sanity from the bill's own make-up: a figure out of all proportion is left for a person to type.
  const size = (out.energyCharge?.value || 0) + (out.fuelSurcharge?.value || 0);
  if (kwh && out.fuelSurcharge && (out.fuelSurcharge.value / kwh < 0.5 || out.fuelSurcharge.value / kwh > 4)) delete out.fuelSurcharge;
  if (out.duty && size && (out.duty.value < size * 0.04 || out.duty.value > size * 0.3)) delete out.duty;
  if (out.demandCharge && out.energyCharge && out.demandCharge.value > out.energyCharge.value) delete out.demandCharge;
  for (const k of ['todNight', 'todPeak']) if (out[k] && kwh && (out[k].value >= kwh || out[k].value < kwh * 0.08)) delete out[k];
  // Total consumption charge: its cell, else the same figure in the Calculation of Charges box.
  const totRead = money(pickMoney(cells.totCons));
  const totPage = tokens.filter(q => Math.abs(q.x / (width || 1) - 0.367) < 0.03).map(q => asNumber(q.t)).filter(v => v && /^\d{7,}\.\d\d$/.test(v)).map(Number)
    .filter(v => v > (out.energyCharge?.value || 0)).sort((a2, b2) => b2 - a2)[0];
  const tot = totRead && totPage && Math.abs(totRead - totPage) > 2 ? totPage : totRead ?? totPage ?? null;
  put('totConsBilled', tot);
  // Demand is what is left of the total after energy and fuel, give or take the smaller lines, so a
  // leading digit picked up from the cell border shows.
  if (tot && out.demandCharge && out.energyCharge && out.fuelSurcharge) {
    const room = tot - out.energyCharge.value - out.fuelSurcharge.value, d = out.demandCharge.value;
    if (d > room * 1.3) {
      const cut = parseFloat(String(d).slice(1));
      if (cut > 0 && cut < room * 1.3) put('demandCharge', cut); else delete out.demandCharge;
    }
  }
  const net = money(pickMoney(cells.net));
  // The bill's own sum settles the duty: current month's bill = consumption charge + duty.
  if (net && tot && net - tot > 1) put('duty', Math.round((net - tot) * 100) / 100, 'derived');
  else if (net && tot && Math.abs(net - tot) <= 1) out.duty = { value: 0, line: 'duty', via: 'derived' }; // exempted
  const duty = out.duty?.value;
  // The bill's own sum is the check: total consumption charge + duty = current month's bill.
  if (tot && duty && (!net || Math.abs(tot + duty - net) > 2)) put('net', Math.round((tot + duty) * 100) / 100, 'derived');
  else put('net', net);
  if (out.net && !(out.net.value > 0)) delete out.net; // a "0" from a blank box or the adjustment page
  // Duty lines. Everything read in the box is a candidate; only figures that add up to the month's
  // units are believed, so a misread line never reaches the bill.
  const colNums = share => tokens.filter(q => Math.abs(q.x / (width || 1) - share) < 0.032).map(q => ({ y: q.y, v: asNumber(q.t) })).filter(x => x.v);
  const inCells = key => [1, 2, 3].flatMap(i => (cells[`${key}${i}`] || []).map(v => ({ y: i * 1e6, v: v.replace(/\.$/, '') })));
  const list = key => [...colNums(key === 'edKwh' ? 0.53 : key === 'edCharge' ? 0.586 : 0.743), ...inCells(key)];
  const units = [...new Map(list('edKwh').filter(x => /^\d{5,8}$/.test(x.v)).map(x => [+x.v, x])).values()].sort((p, q) => p.y - q.y);
  let lines = [];
  if (kwh) {
    outer: for (let i = 0; i < units.length; i++) for (let j = i + 1; j < units.length; j++) {
      const a2 = +units[i].v, b2 = +units[j].v;
      if (Math.abs(a2 + b2 - kwh) <= 1) { lines = [a2, b2]; break outer; }
      for (let k3 = j + 1; k3 < units.length; k3++) if (Math.abs(a2 + b2 + +units[k3].v - kwh) <= 1) { lines = [a2, b2, +units[k3].v]; break outer; }
    }
  }
  if (lines.length) {
    const charges = [...new Set(list('edCharge').map(x => parseFloat(x.v)).filter(v => v > 100))];
    const amounts = [...new Set(list('edAmt').map(x => (x.v.includes('.') ? parseFloat(x.v) : parseFloat(x.v) / 100)).filter(v => v > 10))];
    const bySum = tot, usedAmt = [];
    out.edTypes = { value: lines.length, line: 'duty lines', via: 'grid' };
    lines.forEach((k3, idx) => {
      const i = idx + 1;
      put(`edKwh${i}`, k3);
      // the same rupees per unit on every line, as far as the total is known
      const expect = bySum ? (bySum * k3) / kwh : null;
      const charge = expect ? charges.find(v => Math.abs(v - expect) <= expect * 0.0005) : number(pickWhole(cells[`edCharge${i}`], v => v > 100));
      if (charge) {
        put(`edCharge${i}`, charge);
        // ED rates move in steps of 5%, so an amount must be such a share of this line's charge.
        const amt = amounts.find(v => { const q = v / charge; return !usedAmt.includes(v) && q > 0.02 && q < 0.5 && Math.abs(q - Math.round(q * 20) / 20) < 1e-4; });
        if (amt) { usedAmt.push(amt); put(`edAmt${i}`, amt); put(`edRate${i}`, Math.round((amt / charge) * 20) / 20); }
      }
      if (!out[`edRate${i}`]) put(`edRate${i}`, rateOf(cells[`edRate${i}`]));
    });
    const sumAmt = lines.reduce((a3, _, idx) => a3 + (out[`edAmt${idx + 1}`]?.value || 0), 0);
    if (!out.duty && lines.every((_, idx) => out[`edAmt${idx + 1}`])) put('duty', Math.round(sumAmt * 100) / 100, 'derived');
    // With the duty and one line's amount known, the other line's amount is what remains.
    if (lines.length === 2 && out.duty?.value) {
      const miss = [1, 2].find(i => !out[`edAmt${i}`]), have = 3 - miss;
      if (miss && out[`edAmt${have}`]) put(`edAmt${miss}`, Math.round((out.duty.value - out[`edAmt${have}`].value) * 100) / 100, 'derived');
    }
  }
  // No line's kWh read, but 1: Charges can be told by the total: two rates, and the Ledger works out the rest.
  if (!lines.length && tot) {
    const seen = [...new Set(list('edCharge').map(x => parseFloat(x.v)).filter(v => v > tot * 0.02 && v < tot * 0.98))].sort((p, q) => p - q);
    const pair = seen.find(v => seen.some(w => w !== v && Math.abs(v + w - tot) <= 5));
    const first = number(pickWhole(cells.edCharge1, v => v > tot * 0.02 && v < tot * 0.98)) ?? pair;
    if (first) { out.edTypes = { value: 2, line: 'duty lines', via: 'grid' }; put('edCharge1', first); put('edRate1', rateOf(cells.edRate1)); put('edRate2', rateOf(cells.edRate2)); }
  }
  // ---- The bill's own arithmetic, last: a cell border read as a leading 1, or a 3 read as a 1, makes a
  // figure that cannot be. Each rule below only corrects towards what the bill itself adds up to.
  const r2 = v => Math.round(v * 100) / 100;
  // Duty is the sum of its lines; the month's bill is the consumption charge plus the duty.
  const lineCount = out.edTypes?.value || 0;
  if (lineCount && Array.from({ length: lineCount }, (_, i) => out[`edAmt${i + 1}`]).every(Boolean)) {
    const sum = r2(Array.from({ length: lineCount }, (_, i) => out[`edAmt${i + 1}`].value).reduce((a4, b4) => a4 + b4, 0));
    if (!out.duty || Math.abs(out.duty.value - sum) > 2) put('duty', sum, 'derived');
    if (out.totConsBilled && (!out.net || Math.abs(out.net.value - (out.totConsBilled.value + out.duty.value)) > 2)) put('net', r2(out.totConsBilled.value + out.duty.value), 'derived');
  }
  // The same figure elsewhere on the page with only its first digit different is the figure.
  const twin = (v, ok) => { const t = String(Math.round(v)); return pageNumbers.map(q => q.replace(/\.\d*$/, '')).find(q => q.length === t.length && q !== t && q.slice(1) === t.slice(1) && ok(+q)); };
  // Billing demand is the higher of the actual demand and the floor (85 % of contract on GVCL forms):
  // above the floor, the actual demand is the billing demand.
  const cdv = out.contract?.value, bdv = out.billingDemand?.value;
  if (cdv && bdv) {
    const floor = cdv * 0.85;
    if (bdv > floor + 1 && (!out.actualMD || out.actualMD.value !== bdv)) put('actualMD', bdv, 'derived');
    else if (out.actualMD && out.actualMD.value > bdv + 1) delete out.actualMD;
  }
  // A month's units cannot be drawn at less than their average rate: an actual demand below that is a misread.
  if (out.actualMD && kwh && out.actualMD.value * 744 < kwh) {
    const fix = twin(out.actualMD.value, v => v * 744 >= kwh && (!bdv || v <= bdv + 1));
    if (fix) put('actualMD', +fix); else delete out.actualMD;
  }
  // Demand charge: about what is left of the consumption charge after energy and fuel.
  if (tot && out.demandCharge && out.energyCharge && out.fuelSurcharge) {
    const room = tot - out.energyCharge.value - out.fuelSurcharge.value, d = out.demandCharge.value;
    if (d < room * 0.6) {
      const fix = twin(d, v => v >= room * 0.6 && v <= room * 1.3);
      if (fix) put('demandCharge', +fix); else delete out.demandCharge;
    }
  }
  const consumer = pickWhole(cells.consumerNo, v => v >= 100);
  if (consumer && !out.consumerNo) out.consumerNo = { value: consumer, line: 'consumer no', via: 'grid' };
  return out;
}
/** Everything found on a page: the printed label matcher, and the form reader where it found a figure. */
/*
 * The same HT form as a true text PDF: every word has its exact place, so each heading looks straight
 * down its own column, and each row label straight across. Nothing here is guessed. It also keeps what
 * the label matcher cannot tell apart: Current Month's Bill from Net Payable, and a duty of 0 under an
 * exemption from a duty not read.
 */
function textForm(tokens) {
  if (!tokens || tokens.length < 60) return {};
  const line = tokens.map(q => q.t).join(' ');
  if (!/HT BILL/i.test(line) || !/SUMMARY/i.test(line)) return {};
  const list = [...tokens].sort((a, b) => a.y - b.y || a.x - b.x);
  const first = (re, after = -1) => list.find(q => q.y > after && re.test(q.t));
  const sameRow = (ref, re, tol = 9) => list.find(q => Math.abs(q.y - ref.y) < tol && q !== ref && re.test(q.t));
  const clean = t => String(t).replace(/,/g, '').replace(/%$/, '');
  const isNum = t => /^-?\d*\.?\d+$/.test(clean(t));
  const under = (head, reach = 75) => list.find(q => q.y > head.y + 4 && q.y < head.y + reach && Math.abs(q.x - head.x) < 12 && isNum(q.t));
  const num = q => (q ? parseFloat(clean(q.t)) : null);
  const across = (row, col, tol = 12) => list.find(q => Math.abs(q.y - row.y) < tol && Math.abs(q.x - col.x) < 14 && isNum(q.t));
  const out = {};
  const put = (k, v) => { if (v !== null && v !== undefined && (typeof v !== 'number' || Number.isFinite(v))) out[k] = { value: v, line: k, via: 'pdf' }; };
  const headed = (k, re, after) => { const h = first(re, after); if (h) put(k, num(under(h))); return h; };

  const consumer = first(/^consumer$/i);
  if (consumer) put('consumerNo', under(consumer)?.t ?? null);
  headed('contract', /^contract$/i); headed('actualMD', /^actual$/i); headed('billingDemand', /^billing$/i);
  headed('kwh', /^kwh$/i); headed('kvah', /^kvah$/i); headed('kvarh', /^kvarh$/i); headed('pf', /^avg$/i);
  headed('supplyKv', /^supp$/i);

  const mf = first(/^diff\*mf$/i), peak = first(/^peak$/i);
  if (mf && peak) {
    const night = sameRow(peak, /^night$/i), disc = sameRow(peak, /^tou$/i);
    put('todPeak', num(across(mf, peak)));
    if (night) put('todNight', num(across(mf, night)));
    if (disc) put('touDiscUnits', num(across(mf, disc)));
  }
  // The Electricity Duty box of Calculation of Charges: one line for each rate.
  const calc = first(/^calculation$/i), box = calc && first(/^electricity$/i, calc.y), setOff = first(/^set$/i);
  if (box && setOff) {
    const hK = sameRow(box, /^kwh$/i, 12), hC = sameRow(box, /^consumption$/i, 12), hR = sameRow(box, /^ed$/i, 12), hA = sameRow(box, /^amount$/i, 12), hE = sameRow(box, /^exempted$/i, 12);
    if (hK && hC && hR && hA) {
      const rows = list.filter(q => q.y > box.y + 4 && q.y < setOff.y && Math.abs(q.x - hK.x) < 12 && isNum(q.t));
      let exempt = 0;
      rows.forEach((q, idx) => {
        const i = idx + 1, at = col => num(across(q, col, 7));
        put(`edKwh${i}`, num(q)); put(`edCharge${i}`, at(hC)); put(`edRate${i}`, at(hR)); put(`edAmt${i}`, at(hA));
        if (hE) exempt += at(hE) || 0;
      });
      if (rows.length > 1) put('edTypes', rows.length);
      if (exempt) put('edExempt', Math.round(exempt * 100) / 100);
    }
  }
  // Calculation of Charges, by row label. The Sep 2026 form calls the fuel row Base Fuel charge and adds
  // Variable FPPAS, a percentage on demand + energy + base fuel.
  const moneyCol = calc && first(/^amount$/i, calc.y), rateCol = calc && first(/^rate$/i, calc.y + 40);
  const variable = first(/^variable$/i);
  if (variable && moneyCol) {
    put('fppasVar', num(across(variable, moneyCol, 8)));
    const pct = rateCol && list.find(q => Math.abs(q.y - variable.y) < 8 && Math.abs(q.x - rateCol.x) < 14 && isNum(q.t));
    if (pct) put('fppasPct', num(pct));
  }
  const upto = first(/^J\.ED$/i);
  if (upto) { const d = list.find(q => q.y > upto.y && q.y < upto.y + 60 && /^\d{2}-\d{2}-\d{4}$/.test(q.t)); if (d) put('edExemptUpto', d.t); }

  const sum = first(/^summary$/i);
  if (sum) {
    headed('demandCharge', /^demand$/i, sum.y); headed('energyCharge', /^energy$/i, sum.y); headed('fuelSurcharge', /^fuel$/i, sum.y);
    headed('totConsBilled', /^tot$/i, sum.y); headed('duty', /^electricity$/i, sum.y); headed('net', /^current$/i, sum.y);
    const disc = first(/^disc$/i, sum.y), time = disc && list.filter(q => /^time$/i.test(q.t) && Math.abs(q.y - disc.y) < 5 && q.x < disc.x).sort((a, b) => b.x - a.x)[0];
    const td = time && under(time);
    if (td) put('touDiscount', Math.abs(num(td)));
  }
  return out;
}

/*
 * A text PDF of a Torrent Power HT bill (Ahmedabad, Surat, Dahej, Dholera: one layout), read by position
 * from its text runs. Page one: letter-spaced headings with the figure under each (contract and billing
 * demand in kW, power factor in %, billing month, customer ID) and the meter table, whose "Units consumed"
 * row gives KW (the recorded demand), KWH, TOU KWH, KVAH and NTCT (night units). Page two, Bill Details:
 * each charge as a label with its amount on the same line. Nothing is guessed; the word-by-word matcher
 * read these bills wrongly (the headings fall apart into letters), so for a Torrent bill only this counts.
 *
 * The bill is this month's charges: Total energy charges + Total government duty. Previous dues and
 * delay payment charges in "Amount due" belong to other months, as Current Month's Bill on GVCL bills.
 * The TOU charge, PF adjustment and night (NTC) rebate are left to the Ledger, which works them out from
 * the units and the tariff order, and checks them against the printed Total energy charges.
 */
function torrentForm(runs) {
  if (!runs || runs.length < 40) return null;
  const sq = s => String(s).replace(/\s+/g, '').toUpperCase();
  const all = runs.map(r => ({ ...r, q: sq(r.s) }));
  const has = q => all.some(r => r.q === q);
  if (!has('CONTRACTDEMAND') || !has('BILLINGDEMAND') || !(has('MAJORBILLCOMPONENTS') || all.some(r => /TORRENTPOWER/.test(r.q)))) return null;
  const amount = s => { const m = /-?[\d,]*\d(?:\.\d+)?/.exec(String(s).replace(/\s+/g, '')); if (!m) return null; const v = parseFloat(m[0].replace(/,/g, '')); return Number.isFinite(v) ? (/-\s*$/.test(s) ? -v : v) : null; };
  const head = q => all.find(r => r.q === q);
  const under = (h, reach = 30) => h && all.filter(r => r !== h && r.y > h.y + 3 && r.y < h.y + reach && Math.abs(r.x - h.x) < 15).sort((a, b) => a.y - b.y)[0];
  const out = {};
  const put = (k, v, line, via = 'pdf') => { if (v !== null && v !== undefined && v !== '' && (typeof v !== 'number' || Number.isFinite(v))) out[k] = { value: v, line, via }; };

  // Page one: the headed boxes.
  put('contract', amount(under(head('CONTRACTDEMAND'))?.s), 'Contract demand (kW)');
  put('billingDemand', amount(under(head('BILLINGDEMAND'))?.s), 'Billing demand (kW)');
  const pf = amount(under(head('AVG.POWERFACTOR%'))?.s);
  if (pf !== null) put('pf', pf > 1.2 ? +(pf / 100).toFixed(3) : pf, 'Avg. power factor %');
  const month = /^([A-Za-z]{3})[a-z]*\s+(\d{4})$/.exec(under(head('BILLINGMONTH'))?.s || '');
  if (month) put('month', `${month[1][0].toUpperCase()}${month[1].slice(1, 3).toLowerCase()} ${month[2].slice(2)}`, 'Billing month');
  const id = under(head('CUSTOMERID'));
  if (id && /^\d{4,}$/.test(id.s)) put('consumerNo', id.s, 'Customer ID');

  // The meter table: the header row holds KWH and NTCT; "Units" (consumed) is the row below it. Older
  // bills (2022) print RKVAH, the reactive kVAh, where newer ones print KVAH.
  const kvahHead = all.find(r => r.q === 'KWH' && all.some(o => o.q === 'NTCT' && Math.abs(o.y - r.y) < 3));
  const unitsRow = kvahHead && all.find(r => r.q === 'UNITS' && r.y > kvahHead.y && r.y < kvahHead.y + 80);
  if (kvahHead && unitsRow) {
    const centre = r => r.x + (r.w || 0) / 2;
    const heads = all.filter(r => Math.abs(r.y - kvahHead.y) < 3 && r.x < kvahHead.x + 220 && /^(KW|KWH|TOUKWH|KVAH|NTCT|KVARH|RKVAH)$/.test(r.q));
    const values = all.filter(r => Math.abs(r.y - unitsRow.y) < 4 && r !== unitsRow && amount(r.s) !== null);
    const at = q => {
      const h = heads.find(r => r.q === q);
      if (!h) return null;
      const v = values.slice().sort((a, b) => Math.abs(centre(a) - centre(h)) - Math.abs(centre(b) - centre(h)))[0];
      return v && Math.abs(centre(v) - centre(h)) < 30 ? amount(v.s) : null;
    };
    put('actualMD', at('KW'), 'Units consumed, KW (recorded demand)');
    put('kwh', at('KWH'), 'Units consumed, KWH');
    put('todPeak', at('TOUKWH'), 'Units consumed, TOU KWH');
    put('kvah', at('KVAH'), 'Units consumed, KVAH');
    put('kvarh', at('KVARH') ?? at('RKVAH'), 'Units consumed, KVARH');
    put('todNight', at('NTCT'), 'Units consumed, NTCT (night)');
  }

  // Bill Details (page two): a label, its amount further right on the same line.
  // The same words also head page one's Major Bill Components, so the label taken is the one with a figure.
  const detail = re => {
    for (const label of all.filter(r => re.test(r.s))) {
      // The nearest figure to its right within Bill Details: the tariff box beside it can have a figure
      // at the same height ("b. 1000 kW and above ... 335.00").
      const v = all.filter(r => r !== label && Math.abs(r.y - label.y) < 3 && r.x > label.x + 120 && r.x < label.x + 280 && amount(r.s) !== null).sort((a, b) => a.x - b.x)[0];
      if (v) return { label, value: amount(v.s) };
    }
    return null;
  };
  const energy = detail(/^Energy charges\s*(\(A\))?$/i), fixed = detail(/^Fixed demand charges/i), base = detail(/^Base FPPAS/i) || detail(/^FPPP?A charges$/i);
  const fppas = detail(/^FPPAS charges\s*@/i), totEnergy = detail(/^Total energy charges/i), duty = detail(/^Total government duty/i);
  if (energy) put('energyCharge', energy.value, energy.label.s);
  if (fixed) put('demandCharge', fixed.value, fixed.label.s);
  if (base) {
    put('fuelSurcharge', base.value, base.label.s);
    // Older bills print the fuel rate beside its label: "FPPPA charges @ 231 (paise/unit)".
    const paise = all.find(r => Math.abs(r.y - base.label.y) < 3 && /^@\s*([\d.]+)\s*\(paise/i.test(r.s));
    if (paise) put('fppaRate', parseFloat(/[\d.]+/.exec(paise.s)[0]) / 100, paise.s);
  }
  if (fppas) {
    put('fppasVar', fppas.value, fppas.label.s);
    const pct = /@\s*([\d.]+)\s*%/.exec(fppas.label.s);
    if (pct) put('fppasPct', parseFloat(pct[1]), fppas.label.s);
  }
  if (totEnergy) put('totConsBilled', totEnergy.value, totEnergy.label.s);
  if (duty) put('duty', duty.value, duty.label.s);
  if (totEnergy && duty) put('net', Math.round((totEnergy.value + duty.value) * 100) / 100, 'Total energy charges + Total government duty (this month)', 'derived');
  return out;
}

/*
 * A text PDF of a Rajasthan HT bill (Jodhpur, Jaipur and Ajmer discoms share one form): each figure sits
 * under its column heading. The month is the one the meter was read for: "Billing Month 202505" with
 * the reading on 01-05-2025 is April's consumption. The bill is "Total Current": the Nigam's charges
 * (ND) plus electricity duty (ED), water cess and urban cess. Net Payable carries old credits and
 * arrears, so it is not this month's bill.
 */
function rajForm(runs) {
  if (!runs || runs.length < 80) return null;
  // Top to bottom, then left to right: a label printed twice ("Energy Charges") is taken where it heads its box.
  const all = runs.map(r => ({ ...r, q: String(r.s).replace(/\s+/g, ' ').trim().toUpperCase() })).sort((a, b) => a.y - b.y || a.x - b.x);
  if (!all.some(r => /^(JODHPUR|JAIPUR|AJMER) VIDYUT VITRAN NIGAM/.test(r.q))) return null;
  const amount = s => { const t = String(s).replace(/,/g, '').trim(); return /^-?\d*\.?\d+$/.test(t) ? parseFloat(t) : null; };
  const head = (re, after = -1) => all.find(r => r.y > after && re.test(r.q));
  // The figure under a heading: the nearest one below whose middle lies within the heading's width.
  const under = (h, reach = 45) => {
    if (!h) return null;
    const mid = r => r.x + (r.w || 0) / 2;
    const v = all.filter(r => r.y > h.y + 3 && r.y < h.y + reach && amount(r.s) !== null && mid(r) > h.x - 14 && mid(r) < h.x + (h.w || 0) + 14)
      .sort((a, b) => a.y - b.y || Math.abs(mid(a) - mid(h)) - Math.abs(mid(b) - mid(h)))[0];
    return v ? amount(v.s) : null;
  };
  const out = {};
  const put = (k, v, line, via = 'pdf') => { if (v !== null && v !== undefined && (typeof v !== 'number' || Number.isFinite(v))) out[k] = { value: v, line, via }; };
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const bm = head(/^BILLING MONTH$/), rd = head(/^READING DATE$/);
  const ym = bm && all.find(r => r.y > bm.y && r.y < bm.y + 40 && Math.abs(r.x - bm.x) < 30 && /^20\d{2}(0[1-9]|1[0-2])$/.test(r.s.trim()));
  const read = rd && all.find(r => r.y > rd.y && r.y < rd.y + 40 && Math.abs(r.x - rd.x) < 30 && /^\d{2}-\d{2}-20\d{2}$/.test(r.s.trim()));
  let y = null, m = null;
  if (read) { const [d, mm, yy] = read.s.trim().split('-').map(Number); y = yy; m = mm; if (d <= 7) { m--; if (!m) { m = 12; y--; } } }
  else if (ym) { y = +ym.s.slice(0, 4); m = +ym.s.slice(4) - 1; if (!m) { m = 12; y--; } }
  if (y && m) put('month', `${MON[m - 1]} ${String(y).slice(2)}`, read ? `Reading date ${read.s}` : `Billing month ${ym.s}`);
  const acc = head(/^K\.$/) && all.find(r => /^\d{10,14}$/.test(r.s.trim()) && r.y > 130 && r.y < 160);
  if (acc) put('consumerNo', acc.s.trim(), 'K. No.');
  const dem = head(/^DEMAND\(KVA\)$/);
  put('contract', under(dem, 30), 'Contract demand (kVA)');
  // The meter table: a row for KWH, KVAH and KVA; the Consumption column is the units.
  const cons = head(/^CONSUMPTION$/, head(/^\(A\) METER READING/)?.y ?? 0);
  const meterRow = q => { const n = all.find(r => r.q === q && cons && r.y > cons.y && r.y < cons.y + 80); return n && cons ? all.find(r => Math.abs(r.y - n.y) < 4 && Math.abs(r.x - cons.x) < 20 && amount(r.s) !== null) : null; };
  put('kvah', amount(meterRow('KVAH')?.s), 'Meter: KVAH consumption');
  put('actualMD', amount(meterRow('KVA')?.s), 'Meter: KVA (maximum demand)');
  put('billingDemand', under(head(/^BILLING DEMAND$/)), 'Billing demand');
  put('pf', under(head(/^AV\. P\.F\.$/)), 'Average power factor');
  // Units billed this month (the meter's units less the open-access and test units).
  put('kwh', under(head(/^KWH CONSP\.$/)) ?? amount(meterRow('KWH')?.s), 'KWH consumption');
  put('touDiscUnits', under(head(/^OFF PEAK CONSUMTION$/)), 'Off-peak consumption (12:00 to 16:00)');
  const peaks = all.filter(r => r.q === 'PEAK HOURS').map(h => under(h, 45)).filter(v => v !== null);
  if (peaks.length) put('todPeak', Math.round(peaks.reduce((a, b) => a + b, 0) * 100) / 100, 'Peak hours consumption');
  const rate = head(/^CHARGED EC$/);
  const rv = rate && all.find(r => Math.abs(r.y - rate.y) < 9 && r.x > rate.x + 40 && r.x < rate.x + 120 && amount(r.s) !== null);
  if (rv) put('energyRate', amount(rv.s), 'Charged EC rate');
  const charges = head(/^\(B\) CHARGES/);
  const after = charges ? charges.y : 0;
  put('energyCharge', under(head(/^ENERGY CHARGES$/, after)), 'Energy charges');
  put('demandCharge', under(head(/^FIXED CHARGES$/, after)), 'Fixed charges');
  const fuel = ['REGULAR FUEL AMT.', 'BASE FUEL AMT', 'SPECIAL FUEL AMT.'].map(q => under(all.find(r => r.q === q), 40)).filter(v => v !== null);
  if (fuel.length) put('fuelSurcharge', Math.round(fuel.reduce((a, b) => a + b, 0) * 100) / 100, 'Regular + base + special fuel surcharge');
  const tod = under(head(/^TOD REBATE$/), 40);
  if (tod !== null) put('touDiscount', Math.abs(tod), 'TOD rebate');
  put('totConsBilled', under(head(/^CURRENT ND$/)), 'Current ND (the Nigam\'s charges)');
  put('duty', under(head(/^CURRENT ED$/)), 'Current ED');
  put('net', under(head(/^TOTAL CURRENT$/)), 'Total current');
  return out;
}

/** The consumer number in printed words, as on a bill's second page or a text PDF. */
function consumerNoIn(text) {
  const m = /consumer\s*(?:no|number|num)?\.?\s*[:.\-]?\s*([0-9][0-9\-\/]{3,20})/i.exec(String(text || ''));
  return m ? m[1].replace(/\D+$/, '') : null;
}
function pageHits(r) {
  const hits = { ...extractBill(r.tokens.length ? r.tokens : r.text), ...formHits(r.tokens, r.width) };
  const found = r.cells ? cellHits(r.cells, hits, r.tokens, r.width) : hits;
  if (!found.consumerNo) { const no = consumerNoIn(r.text); if (no) found.consumerNo = { value: no, line: 'consumer no', via: 'text' }; }
  return found;
}
function billScore(r) {
  const hits = pageHits(r);
  const figures = FIGURES.reduce((n, k) => n + (hits[k] ? 1 : 0), 0);
  const words = (r.text.match(/\b(electricity|bill|consumer|units?|kwh|kvah?|demand|energy|charges?|tariff|vij|torrent|fppa|meter)\b/gi) || []).length;
  return figures * 8 + (hits.month ? 6 : 0) + Math.min(words, 12);
}
/**
 * One page or photograph. Tried plainly first; a poor result is tried again sharpened for shadows,
 * then turned, and the best reading wins. A clean page takes one pass.
 */
async function ocrImage(dataUrl, status, signal) {
  // PaddleOCR only: straight, then turned when the page made no sense.
  const passes = [{}, { quarter: 1, say: 'Turning the picture…' }, { quarter: 3, say: 'Turning the picture…' }, { quarter: 2, say: 'Turning the picture…' }];
  let best = null, bestScore = -1, upright = false;
  for (const p of passes) {
    if (signal?.aborted) throw new Error('stopped');
    if (paddleBroken) throw new Error('PaddleOCR could not start in this browser. Type this bill in, or try Chrome or Edge on a computer.');
    if (p.quarter && upright) continue; // read cleanly, so the right way up: turning it only wastes minutes
    if (p.quarter && bestScore >= 30) continue; // already the right way up
    let r;
    try { r = await paddleOnce(dataUrl, status, p); }
    catch (e) { if (signal?.aborted || paddleBroken || !best) throw e; continue; } // a turned reading that failed: keep the straight one
    // Many lines read with confidence: the page is straight, whatever is on it.
    if (!p.quarter && r.lineCount >= 15 && r.conf >= 0.8) upright = true;
    const score = billScore(r);
    if (p.quarter) r.turned = true; // its word positions are on the turned picture, not the saved one
    if (score > bestScore) { best = r; bestScore = score; }
    if (bestScore >= 72) break; // eight or more figures in hand
    // A page PaddleOCR read cleanly is done: turning a straight page only wastes minutes. What it found is what the page holds (an adjustment report,
    // a notice or an advert finds nothing, and is left out as not a bill).
    if (upright) break;
  }
  if (!best) return { text: '', tokens: [], width: 0, score: 0 };
  return { ...best, score: bestScore }; // no text at all simply scores nothing: "not a bill"
}
const NOT_A_BILL = 14;
/** A picture small enough to keep: the longest side at most 1800 px, as a JPEG. */
async function shrink(dataUrl) {
  const i = await loadImg(dataUrl);
  const s = Math.min(1, 1800 / Math.max(i.naturalWidth, i.naturalHeight));
  const cv = document.createElement('canvas');
  cv.width = Math.round(i.naturalWidth * s); cv.height = Math.round(i.naturalHeight * s);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
  cx.drawImage(i, 0, 0, cv.width, cv.height);
  return { dataUrl: cv.toDataURL('image/jpeg', 0.82), w: cv.width, h: cv.height };
}

/**
 * Readings of pages that belong to one bill become one bill: the same month, or a page with no month
 * after a page that has one. The picture kept is the page with most of the figures.
 */
function joinScans(list) {
  const bills = [];
  for (const s of list) {
    const hits = pageHits(s.r);
    const month = hits.month ? String(hits.month.value).toLowerCase() : '';
    const last = bills[bills.length - 1];
    const twoBills = last && hits.kwh && hits.net && last.hits.kwh && last.hits.net; // both carry a bill's own figures
    if (last && !twoBills && (!month || !last.month || month === last.month)) {
      for (const [k, h] of Object.entries(hits)) if (!last.hits[k]) last.hits[k] = h;
      last.month ||= month;
      if (s.r.score > last.score) { last.score = s.r.score; last.img = s.img; last.name = s.name; last.r = s.r; }
    } else bills.push({ hits, month, score: s.r.score, img: s.img, name: s.name, r: s.r });
  }
  // The words of the page kept with the picture, with where they sit (the consumer number check uses
  // them). A reading of the turned picture does not match the saved picture, so it is not kept.
  return bills.map(b => hitsToBill(b.hits, 'ocr', b.name, b.img,
    b.r && !b.r.turned && b.r.tokens?.length ? { tokens: b.r.tokens, width: b.r.width } : null));
}

const hitsToBill = (hits, how, name, img, words = null) => {
  addDerivedRateHits(hits);
  const fields = {}, sources = {};
  for (const [k, h] of Object.entries(hits)) { fields[k] = h.value; sources[k] = h.via === 'derived' ? 'derived' : how; }
  const doubt = sanityCheck(fields);
  for (const k of Object.keys(doubt)) delete sources[k];
  return { fields, sources, doubt, how, name, img, words };
};

/**
 * Figures no bill can carry are taken out, so they are typed from the picture instead of trusted: a
 * power factor above 1, a bill amount far from the units at any rate, duty bigger than the bill. What
 * was read is kept aside (doubt), to show beside the empty box. Returns { field: value read }.
 */
function sanityCheck(f) {
  const doubt = {};
  const n = k => (typeof f[k] === 'number' && Number.isFinite(f[k]) ? f[k] : null);
  const drop = k => { if (f[k] !== undefined && f[k] !== null) { doubt[k] = f[k]; delete f[k]; } };
  const MONEY = ['net', 'totConsBilled', 'energyCharge', 'demandCharge', 'fuelSurcharge', 'duty', 'fppasVar'];
  for (const k of ['kwh', 'kvah', 'kvarh', 'actualMD', 'billingDemand', 'contract', 'pf', 'energyRate', 'fppaRate', 'todNight', 'todPeak', ...MONEY])
    if (n(k) !== null && n(k) < 0) drop(k);
  if (n('pf') !== null && (n('pf') > 1 || n('pf') < 0.3)) drop('pf');
  if (n('kwh') !== null && n('kwh') < 1) drop('kwh');
  for (const k of ['energyRate', 'fppaRate']) if (n(k) !== null && n(k) > 25) drop(k);
  // A charge of nothing is a charge not read.
  for (const k of ['kwh', 'net', 'energyCharge', 'energyRate', 'totConsBilled', 'actualMD', 'billingDemand', 'contract']) if (n(k) === 0) drop(k);
  // The bill amount is the consumption charges plus duty and a few small items.
  if (n('net') && n('totConsBilled') && (n('net') < n('totConsBilled') * 0.9 || n('net') > n('totConsBilled') * 1.6)) drop('net');
  // Nor less than its own main charges (a net payable after an advance or credit is not this month's bill).
  const parts = (n('energyCharge') || 0) + (n('demandCharge') || 0) + (n('fuelSurcharge') || 0);
  if (n('net') && parts && n('net') < parts * 0.85) drop('net');
  // The units must fit the demand: a load factor between 0.5% and 100% of the month's 744 hours.
  // The largest demand on the bill: a demand misread small must not throw out good units.
  const kva = Math.max(n('actualMD') || 0, n('billingDemand') || 0, n('contract') || 0) || null;
  const lfOk = u => !kva || (u <= kva * 744 * 1.05 && u >= kva * 744 * 0.005);
  const moneyOk = u => (n('net') && n('net') / u >= 2.5 && n('net') / u <= 40) || (n('energyCharge') && n('energyCharge') / u >= 1.5 && n('energyCharge') / u <= 15);
  if (n('kwh') && !lfOk(n('kwh'))) { if (moneyOk(n('kwh'))) { if (n('kwh') > kva * 744 * 1.05) for (const k of ['actualMD', 'billingDemand', 'contract']) drop(k); } else drop('kwh'); }
  // Units against money: an HT bill comes to about 4 to 25 rupees a unit, all charges in.
  const kwh = n('kwh'), net = n('net'), ec = n('energyCharge');
  const ecOk = kwh && ec ? ec / kwh >= 1.5 && ec / kwh <= 15 : null;
  if (kwh && net && (net / kwh < 2.5 || net / kwh > 40)) {
    if (ecOk === true) drop('net');
    else if (ec && net / ec >= 1 && net / ec <= 4) drop('kwh');
    else if (kva) drop('net'); // the units fit the demand, so the amount is the misread one
    else { drop('net'); drop('kwh'); }
  } else if (ecOk === false && n('kwh') && n('net')) drop('energyCharge');
  // With no units read, the time-of-day units still show the scale of the bill.
  const floor = n('kwh') ? null : Math.max(n('todNight') || 0, n('touDiscUnits') || 0);
  if (floor) {
    if (n('net') !== null && n('net') < floor * 2.5) drop('net');
    if (n('energyCharge') !== null && n('energyCharge') < floor * 1.5) drop('energyCharge');
    if (n('kvah') !== null && n('kvah') < floor) drop('kvah');
  }
  if (kva && n('net') !== null && n('net') > kva * 744 * 40) drop('net');
  const bill = n('net') ?? n('totConsBilled');
  if (bill) for (const k of ['energyCharge', 'demandCharge', 'fuelSurcharge', 'duty', 'fppasVar']) if (n(k) !== null && n(k) > bill * 1.05) drop(k);
  if (n('net') && n('duty') !== null && n('duty') > n('net') * 0.3) drop('duty');
  if (n('kwh') && n('kvah') !== null && (n('kvah') < n('kwh') * 0.98 || n('kvah') > n('kwh') / 0.3)) drop('kvah');
  if (n('kwh') && n('kvarh') !== null && n('kvarh') > n('kwh') * 3) drop('kvarh');
  // Demand is charged at roughly 100 to 1,000 rupees a kVA a month.
  const dkva = n('billingDemand') || n('actualMD');
  if (dkva && n('demandCharge') !== null && (n('demandCharge') < dkva * 100 || n('demandCharge') > dkva * 1000)) drop('demandCharge');
  const cd = n('contract');
  if (cd && n('billingDemand') !== null && (n('billingDemand') > cd * 3 || n('billingDemand') < cd * 0.3)) drop('billingDemand');
  if (cd && n('actualMD') !== null && n('actualMD') > cd * 4) drop('actualMD');
  // A month has at most 744 hours: the demand must be able to carry the units.
  if (n('kwh') && n('actualMD') && n('actualMD') * 744 < n('kwh') * 0.9) drop('actualMD');
  for (const k of ['todNight', 'todPeak', 'touDiscUnits']) if (n('kwh') && n(k) !== null && n(k) > n('kwh') * 1.02) drop(k);
  return doubt;
}

/** At most n of these at once; the rest wait their turn, in order. */
const limiter = n => {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active >= n || !waiting.length) return;
    active++;
    const [fn, res, rej] = waiting.shift();
    Promise.resolve().then(fn).then(res, rej).finally(() => { active--; next(); });
  };
  return fn => new Promise((res, rej) => { waiting.push([fn, res, rej]); next(); });
};
const KEY_FIGURES = ['kwh', 'net', 'pf', 'actualMD', 'energyCharge', 'demandCharge', 'fuelSurcharge', 'duty', 'contract', 'billingDemand'];
const keyFound = bill => KEY_FIGURES.filter(k => bill.fields[k] !== undefined && bill.fields[k] !== null).length;

/**
 * Every bill in the files given: PDFs (one or many bills) and photographs.
 *   status(text)      the latest step, in words
 *   progress(state)   { files: [{ name, state, pages, done, found, note }], lanes } after every change;
 *                     state is waiting, opening, reading, done, few (read, but few figures), notbill,
 *                     failed or stopped
 *   signal            an AbortSignal: stops the readers; bills already read are still returned
 * Files are read side by side, and so are the pages of a scanned PDF; text PDFs take a moment each.
 */
export async function readBills(files, opts = {}) {
  if (typeof opts === 'function') opts = { status: opts };
  const { status = () => {}, progress = () => {}, signal } = opts;
  pool.size = readerLanes();
  const track = files.map(f => ({ name: f.name, state: 'waiting', pages: 0, done: 0, found: 0, note: '' }));
  const emit = () => { try { progress({ files: track.map(t => ({ ...t })), lanes: pool.size }); } catch { /* the page's own drawing */ } };
  const mark = (i, patch) => { Object.assign(track[i], patch); emit(); };
  const stopAll = () => stopPaddle();
  signal?.addEventListener('abort', stopAll, { once: true });
  emit();
  // Pages in flight: enough to keep every reader busy (each page is cut into bands), few enough that the
  // first bills come back early instead of all of them together at the end.
  const pages = limiter(Math.max(1, Math.ceil(pool.size / 2)));
  const opening = limiter(2); // a PDF is drawn page by page into pictures: two at a time is plenty
  const perFile = files.map(() => []), photos = [], skipped = [];
  const readPage = (i, dataUrl, label) => pages(async () => {
    if (signal?.aborted) throw new Error('stopped');
    mark(i, { state: 'reading', note: label });
    const r = await ocrImage(dataUrl, t => { status(`${files[i].name}: ${t}`); mark(i, { note: t }); }, signal);
    mark(i, { done: track[i].done + 1 });
    return r;
  });
  const finish = (i, bills, notBill) => {
    const found = bills.reduce((n, b) => Math.max(n, keyFound(b)), 0);
    mark(i, { state: bills.length ? (found >= 4 ? 'done' : 'few') : notBill ? 'notbill' : 'few', found, note: '' });
  };
  try {
    await Promise.all(files.map((file, i) => (async () => {
      if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
        mark(i, { state: 'opening', note: 'Opening…' });
        const bills = [];
        await opening(() => ingestBillPdf(file, b => bills.push(b)));
        mark(i, { pages: bills.reduce((n, b) => n + (b.textLayer ? 1 : b.pages.length), 0) });
        const out = [], scanned = [];
        for (const b of bills) {
          if (b.textLayer) {
            // A Torrent bill is read by its own layout only: the word matcher misreads it.
            const torrent = torrentForm(b.runs) || rajForm(b.runs);
            if (torrent && torrent.kwh) out.push(hitsToBill(torrent, 'pdf', b.src, b.img));
            else {
              const hits = extractBill(b.tokens.length ? b.tokens : b.text), no = consumerNoIn(b.text);
              if (no) hits.consumerNo = { value: no, line: 'consumer no', via: 'text' };
              Object.assign(hits, textForm(b.tokens));
              out.push(hitsToBill(hits, 'pdf', b.src, b.img));
            }
            mark(i, { done: track[i].done + 1 });
            continue;
          }
          // A scanned PDF: pictures of pages, often with notices and adverts between the bills. Its pages
          // are read side by side and put back in order.
          const reads = await Promise.all(b.pages.map(page => readPage(i, page.sharp || page.img.dataUrl, `Page ${page.no}`)));
          b.pages.forEach((page, k) => {
            if (reads[k].score < NOT_A_BILL) skipped.push(`${file.name} page ${page.no}`);
            else scanned.push({ r: reads[k], name: `${file.name} p${page.no}`, img: page.img });
          });
        }
        out.push(...joinScans(scanned));
        perFile[i] = out;
        finish(i, out, bills.length > 0);
      } else {
        mark(i, { state: 'opening', pages: 1, note: 'Opening…' });
        const original = await fileToDataUrl(file);
        const img = await shrink(original);
        const r = await readPage(i, original, 'Photo');
        if (r.score < NOT_A_BILL) { skipped.push(file.name); finish(i, [], true); return; }
        photos.push({ i, s: { r, name: file.name, img } });
        const one = joinScans([{ r, name: file.name, img }]);
        finish(i, one, false);
      }
    })().catch(e => {
      const stopped = signal?.aborted || e.message === 'stopped';
      mark(i, { state: stopped ? 'stopped' : 'failed', note: stopped ? '' : e.message });
    })));
  } finally {
    signal?.removeEventListener('abort', stopAll);
    stopAll(); // the readers take a few hundred MB while loaded; the browser cache keeps the download
    paddleBroken = false; // one bad page or a slow start is no reason to skip it for the next bills
  }
  const out = perFile.flat();
  // Photographs: the two sides of one bill come together, in the order the files were chosen.
  out.push(...joinScans(photos.sort((a, b) => a.i - b.i).map(p => p.s)));
  out.skipped = skipped;
  out.files = track.map(t => ({ ...t }));
  return out;
}
export { ocrImage, pageHits, formFit, BILL_FIELDS, sanityCheck, extractBill, consumerNoIn, textForm, torrentForm, rajForm, fixGroupingPoints };
/* One page through PaddleOCR and its figures: for checking the reader on real bills. */
export async function readPageWith(engine, dataUrl, status = () => {}, opts = {}) {
  pool.size = opts.lanes || readerLanes();
  const r = await paddleOnce(dataUrl, status, opts);
  return { hits: pageHits(r), score: billScore(r), text: r.text, ms: r.ms };
}
export function stopReaders() { stopPaddle(); }
