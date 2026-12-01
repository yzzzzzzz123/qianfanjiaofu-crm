export function peoplePicker(escape, {name,label,people,selected=[],wide=false}) {
  const checked=new Set(selected);
  return '<fieldset class="people-picker'+(wide?' rec-field-wide':'')+'" data-name="'+escape(name)+'"><legend>'+escape(label)+'</legend>'+
    '<details><summary><span data-people-summary></span></summary>'+
    '<div class="people-picker-body">'+(people.length>6?'<input type="search" data-people-search aria-label="搜索'+escape(label)+'" placeholder="搜索姓名或角色">':'')+
    '<div class="people-picker-list">'+people.map(person=>
      '<label><input type="checkbox" name="'+name+'" value="'+escape(person.id)+'"'+(checked.has(person.id)?' checked':'')+'>'+
      '<span data-person-name="'+escape(person.name)+'">'+escape(person.name)+(person.role?' <small>'+escape(person.role)+'</small>':'')+'</span></label>').join('')+
    '</div><p data-people-empty hidden>没有符合条件的人员</p></div></details></fieldset>';
}

// Handle outside clicks once, including for pickers added by later form renders.
document.addEventListener('click', event => {
  for (const details of document.querySelectorAll('.people-picker > details[open]')) {
    if (!details.contains(event.target)) details.open = false;
  }
}, true);

export function bindPeoplePickers(root) {
  for(const picker of root.querySelectorAll('.people-picker')) {
    const choices=[...picker.querySelectorAll('input[type=checkbox]')];
    const summary=picker.querySelector('[data-people-summary]');
    const search=picker.querySelector('[data-people-search]');
    function update() {
      const selected=choices.filter(input=>input.checked).map(input=>input.nextElementSibling.dataset.personName);
      summary.textContent=selected.length>2?'已选 '+selected.length+' 人 · '+selected.slice(0,2).join('、')+'等':selected.join('、') || '选择人员';
      summary.title=selected.join('、');
    }
    function filter() {
      const term=(search?.value || '').trim().toLowerCase();
      for(const input of choices) input.parentElement.hidden=!input.parentElement.textContent.toLowerCase().includes(term);
      picker.querySelector('[data-people-empty]').hidden=choices.some(input=>!input.parentElement.hidden);
    }
    picker.addEventListener('change',update);
    search?.addEventListener('input',filter);
    update();
    filter();
  }
}
