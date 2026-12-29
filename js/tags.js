// タグ：チップでの選択、タグ管理（名称変更・一括削除・一括付与）

// タグのチップ選択（複数選択）＋新規タグ入力欄
function createTagPicker(chipsId, inputId){
  const wrap = document.getElementById(chipsId);
  const input = document.getElementById(inputId);
  const selected = new Set();
  let known = [];         // 登録済みのタグ（render・limit で渡された候補）
  const added = new Set(); // 入力欄から追加した、まだ保存していないタグと、limit で候補から外れた選択中のタグ
  let emptyText = '';      // 候補がひとつもないときに出す文
  function draw(){
    wrap.innerHTML = '';
    const shown = [...new Set([...known, ...added])];
    if(!shown.length && emptyText) wrap.append(h('p', {class:'tm-note chips-empty'}, emptyText));
    shown.forEach(tag=>{
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip' + (selected.has(tag) ? ' on' : '');
      chip.textContent = tag;
      chip.addEventListener('click', ()=>{
        if(selected.has(tag)) selected.delete(tag); else selected.add(tag);
        chip.classList.toggle('on', selected.has(tag));
      });
      wrap.appendChild(chip);
    });
  }
  // 入力欄の文字をタグのチップにして選択済みにする
  function addFromInput(){
    const tags = splitTags(input.value);
    if(!tags.length) return;
    tags.forEach(t=>{ if(!known.includes(t)) added.add(t); selected.add(t); });
    input.value = '';
    draw();
  }
  // 改行（Enter）で追加する。日本語入力の変換確定の Enter では追加しない。フォームも送信しない
  input.addEventListener('keydown', e=>{
    if(e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    addFromInput();
  });
  return {
    render(tags){
      // 名称変更・削除で無くなったタグは選択状態からも外す（入力欄から追加したタグは残す）
      [...selected].forEach(t=>{ if(!tags.includes(t) && !added.has(t)) selected.delete(t); });
      known = tags;
      emptyText = '';
      draw();
    },
    // 候補を tags に絞る（カテゴリに合わせるとき用）。選んでいるタグは候補になくてもチップのまま残す
    // 候補にないタグも、入力欄に入れれば付けられる。empty：候補がひとつもないときに出す文
    limit(tags, empty = ''){
      [...added].forEach(t=>{ if(!selected.has(t)) added.delete(t); });
      known = tags;
      selected.forEach(t=>{ if(!known.includes(t)) added.add(t); });
      emptyText = empty;
      draw();
    },
    // render の前に呼ぶと、そのタグを選択済みの状態で表示する
    select(tag){ selected.add(tag); },
    // 選択中のタグを入れ替える（一覧のタップでフォームに入力するとき用）
    set(tags){
      // 候補のチップにないタグは、選択状態が見えるようチップとして追加する
      selected.clear();
      added.clear();
      tags.forEach(t=>{ if(!known.includes(t)) added.add(t); selected.add(t); });
      input.value = '';
      draw();
    },
    // 選択中のタグと、入力欄に残っているタグを「,」区切りの文字列にする
    value(){
      return [...new Set([...selected, ...splitTags(input.value)])].join(',');
    },
    clear(){
      selected.clear();
      added.clear();
      input.value = '';
      draw();
    }
  };
}
// 登録・編集画面で、タグの候補を選んでいるカテゴリのタグに絞る関数を作る
// cats()：選んでいるカテゴリの配列（空なら全タグを出す）、tagsOf(c)：カテゴリ c のデータに付いているタグ、allTags()：全タグ
// ほかのカテゴリにしかないタグは、新規入力欄に入れると付けられる
const TAG_LIMIT_NOTE = 'カテゴリを選ぶと、そのカテゴリで使っているタグだけを出します。ほかのカテゴリのタグも、入力欄に入れると付けられます。';
function categoryTagSync(picker, cats, tagsOf, allTags){
  return ()=>{
    const cs = [...new Set(cats().filter(Boolean))];
    if(!cs.length){ picker.limit(allTags()); return; }
    picker.limit(uniqSorted(cs.flatMap(tagsOf)), 'このカテゴリで使っているタグはまだありません。入力欄に入れて追加できます。');
  };
}
// カテゴリが空のデータを出す見出し・候補の名前
const UNCATEGORIZED = '未分類';
// カテゴリごとの件数を、並び順の [{name, count}] にする
// order にあるカテゴリはその順で先頭に、ほかは件数の多い順（同じなら五十音順）、「未分類」は最後
function categoryCounts(cats, order = []){
  const counts = {};
  cats.forEach(c=>{ counts[c] = (counts[c] || 0) + 1; });
  const rank = c=>c === UNCATEGORIZED ? 1 : order.includes(c) ? order.indexOf(c) - order.length : 0;
  return Object.keys(counts)
    .sort((a, b)=>rank(a) - rank(b) || counts[b] - counts[a] || a.localeCompare(b, 'ja'))
    .map(name=>({name, count:counts[name]}));
}
function tmTagCounts(){
  const counts = {};
  // 在庫は商品単位で数える（同じ商品のロットは1件）
  groupStock().forEach(g=>splitTags(g.tags).forEach(t=>counts[t] = (counts[t] || 0) + 1));
  return counts;
}

// GASでタグを一括操作し、成功したら候補とカウントを読み込み直す
function tagOp(payload){
  tm.busy = true;
  return postToGas({type:'tag', ...payload})
    .then(res=>{
      if(res.status !== 'success') throw new Error(res.message || '処理に失敗しました');
      return loadStock().then(()=>res);
    })
    .finally(()=>{ tm.busy = false; });
}
function hasSeparator(name){
  if(/[,，、]/.test(name)){ toastError('タグ名に「,」「、」は使えません'); return true; }
  return false;
}

function tmListView(){
  tmTitle.textContent = '在庫のタグ';
  const counts = tmTagCounts();
  const tags = uniqSorted(Object.keys(counts));
  const input = h('input', {type:'text', placeholder:'新しいタグ名'});
  const next = ()=>{
    const name = normText(input.value);
    if(!name || hasSeparator(name)) return;
    tmShow(counts[name] ? tmDetailView : tmAssignView, name);
  };
  tmBody.append(
    h('div', {class:'tm-section'},
      h('h3', {}, '新しいタグを作って付ける'),
      h('div', {class:'tm-inline'}, input, h('button', {type:'button', class:'tm-btn', onclick:next}, '次へ'))),
    h('div', {class:'tm-section'},
      h('h3', {}, '登録済みのタグ'),
      tags.length
        ? tags.map(t=>linkRow(t, '', ()=>tmShow(tmDetailView, t), {right:`${counts[t]}件`}))
        : h('p', {class:'tm-note'}, 'タグはまだありません'))
  );
}

function tmDetailView(tag){
  tmTitle.textContent = tag;
  const count = tmTagCounts()[tag] || 0;
  const input = h('input', {type:'text', value:tag});
  const renameBtn = h('button', {type:'button', class:'tm-btn', onclick:()=>{
    const newName = normText(input.value);
    if(!newName || newName === tag || hasSeparator(newName)) return;
    if(tmTagCounts()[newName] && !confirm(`「${newName}」は既にあります。「${tag}」を「${newName}」に統合しますか？`)) return;
    renameBtn.disabled = true;
    tagOp({action:'rename', tag, newName})
      .then(res=>{ toast(`${res.count}件のタグ名を変更しました`); tm.stack[tm.stack.length - 1] = [tmDetailView, [newName]]; tmRender(); })
      .catch(err=>{ toastError(errMsg(err)); renameBtn.disabled = false; });
  }}, '変更');
  const deleteBtn = makeHoldButton('長押しでタグを削除', reset=>{
    tagOp({action:'delete', tag})
      .then(res=>{ toast(`${res.count}件から「${tag}」を外しました`); tm.stack.pop(); tmRender(); })
      .catch(err=>{ toastError(errMsg(err)); reset(); });
  });
  tmBody.append(
    h('p', {class:'tm-note tm-lead'}, `${count}件に付いています`),
    h('div', {class:'tm-section'},
      h('h3', {}, '名前を変更'),
      h('div', {class:'tm-inline'}, input, renameBtn),
      h('p', {class:'tm-note'}, '既にあるタグ名にすると、2つのタグが1つにまとめられます。')),
    h('div', {class:'tm-section'},
      h('h3', {}, 'まとめて付ける'),
      h('button', {type:'button', class:'tm-btn tm-wide', onclick:()=>tmShow(tmAssignView, tag)}, '付ける行を選ぶ')),
    h('div', {class:'tm-section'},
      h('h3', {}, '削除'),
      h('p', {class:'tm-note'}, 'すべての行からこのタグを外します。行そのものは削除されません。'),
      deleteBtn)
  );
}

function tmAssignView(tag){
  tmTitle.textContent = `「${tag}」を付ける`;
  const selected = new Map(); // key → GASに送る対象
  const submit = h('button', {type:'button', class:'tm-btn tm-wide'});
  const update = ()=>{
    submit.disabled = selected.size === 0;
    submit.textContent = selected.size ? `${selected.size}件に付ける` : '付ける行を選んでください';
  };
  submit.addEventListener('click', ()=>{
    submit.disabled = true;
    submit.textContent = '処理中…';
    tagOp({action:'assign', tag, targets:[...selected.values()]})
      .then(res=>{
        toast(`${res.count}件に「${tag}」を付けました`);
        tm.stack.pop();
        const [view, args] = tm.stack[tm.stack.length - 1];
        if(view === tmDetailView && args[0] === tag) tmRender(); else tmShow(tmDetailView, tag);
      })
      .catch(err=>{ toastError(errMsg(err)); update(); });
  });
  update();
  tmFoot.append(submit);

  const makeRow = (key, target, title, sub, has)=>{
    const cb = h('input', {type:'checkbox', checked:has, disabled:has, onchange:()=>{
      if(cb.checked) selected.set(key, target); else selected.delete(key);
      update();
    }});
    return h('label', {class:'tm-check' + (has ? ' done' : '')}, cb,
      h('div', {class:'main'}, h('div', {class:'t1'}, title), h('div', {class:'t2'}, has ? '付与済み' : sub)));
  };

  const groups = groupStock().sort((a,b)=>a.name.localeCompare(b.name, 'ja'));
  if(!groups.length){ tmBody.append(h('p', {class:'tm-note'}, '商品がありません')); return; }
  groups.forEach(g=>{
    const tags = splitTags(g.tags);
    const sub = [stockCategoryOf(g), g.location, ...tags].filter(Boolean).join('・');
    tmBody.append(makeRow(g.name, g.name, g.name, sub, tags.includes(tag)));
  });
}
