import {requestJSON} from "../shared/http.js";
import {apiRoot, button, by, errorText, node, state, text} from "./state.js";
import {goPage, paintMarks} from "./viewport.js";

export function showFind(open) {
  by('findBar').hidden = !open;
  by('findButton').setAttribute('aria-expanded', String(open));
  if (open) {
    by('findTerm').focus();
    by('findTerm').select();
  } else {
    ++state.searchNumber;
    state.found = null;
    paintMarks();
    by('findButton').focus();
  }
}

export function focusResult(index) {
  state.focusedResult = index;
  state.found = state.searchResults[index];
  return goPage(state.found.page);
}

export async function findText(e, direction = 1) {
  e?.preventDefault();
  const query = by('findTerm').value.trim();
  if (!query)
    return;
  const n = ++state.searchNumber, host = by('findResults');
  host.textContent = text('正在查找…', 'Searching…');
  try {
    const data = await requestJSON(apiRoot + '/pages/search?q=' + encodeURIComponent(query));
    if (n !== state.searchNumber)
      return;
    // Include pages that the reader has explicitly recognized offline.
    for (const [page, rec] of state.recognized) {
      if (data.items.some(x => x.page === page))
        continue;
      const lower = rec.text.toLocaleLowerCase(), term = query.toLocaleLowerCase();
      let at = 0;
      while ((at = lower.indexOf(term, at)) !== -1) {
        if (data.items.length >= 120) {
          data.limited = true;
          break;
        }
        data.items.push({
          page,
          start: at,
          end: at + term.length,
          text: rec.text.slice(Math.max(0, at - 30), at + term.length + 40)
        });
        at += term.length;
      }
    }
    data.items.sort((a, b) => a.page - b.page || a.start - b.start);
    state.searchResults = data.items;
    state.searchedTerm = query;
    state.focusedResult = -1;
    host.replaceChildren(node(
        'p',
        data.items.length ? (data.limited ? '显示前 120 处匹配' : '共 ' + data.items.length + ' 处匹配') :
                            '未找到匹配文字',
        'muted'));
    data.items.forEach((hit, i) => host.append(button('第 ' + hit.page + ' 页 · ' + hit.text,
        () => focusResult(i), 'menu-item reader-find-result')));
    if (data.items.length)
      await focusResult(direction === 1 ? 0 : data.items.length - 1);
    else {
      state.found = null;
      paintMarks();
    }
  } catch (err) {
    if (n === state.searchNumber)
      host.textContent = errorText(err);
  }
}

export function advanceFind(direction) {
  if (by('findBar').hidden)
    showFind(true);
  if (!by('findTerm').value.trim())
    return;
  if (by('findTerm').value.trim() !== state.searchedTerm || !state.searchResults.length)
    return findText(null, direction);
  const offset = state.focusedResult < 0 && direction === -1 ? 0 : state.focusedResult;
  return focusResult((offset + direction + state.searchResults.length) % state.searchResults.length);
}
