// 設定と管理：各画面の右上の「…」から開く。リスト・タグ・ラベルの管理と、合言葉、最新版の読み込み

function openMenu(){ openSheet('menu', menuView); }
function menuView(){
  tmTitle.textContent = '設定と管理';
  const reload = h('button', {type:'button', class:'cancel-btn'}, '最新版を読み込む');
  reload.addEventListener('click', ()=>reloadLatest(reload)); // js/main.js
  tmBody.append(
    h('div', {class:'tm-section'},
      linkRow('リストとカテゴリ', '買い物の店、家事、用事', ()=>tmShow(tmTodoListsView), {iconName:'check'}),
      linkRow('在庫のタグ', '名前の変更・まとめて付ける・削除', ()=>tmShow(tmListView), {iconName:'box'}),
      linkRow('予定のラベル', '名前・色・並び順', ()=>tmShow(calLabelsView), {iconName:'cal'}),
      linkRow('合言葉', appKeyStatusText(), ()=>openAppKey(), {iconName:'key'})),
    reload);
}
menuView.short = true;
