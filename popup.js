const root = document.documentElement;
root.dataset.theme = localStorage.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

const ease = 'cubic-bezier(.2, .8, .2, 1)';
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let todos = [];
let archived = [];
let pages = {};
let view = 'todos';

const visible = () => (view === 'todos' ? todos : archived);
const save = () => chrome.storage.local.set({ todos, archived });

const toIsoDate = date => date.toLocaleDateString('sv');
const parseDate = isoDate => new Date(`${isoDate}T00:00`);
const addDays = (date, count) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + count);
const addMonths = (date, count) => {
  const lastDay = new Date(date.getFullYear(), date.getMonth() + count + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() + count, Math.min(date.getDate(), lastDay));
};
const formatDeadline = deadline => {
  const date = parseDate(deadline);
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  return date.toLocaleDateString('en', { weekday: 'short', month: 'short', day: 'numeric', year });
};
const isOverdue = deadline => deadline < toIsoDate(new Date());

const urlPattern = /https?:\/\/(?:\([^\s()]*\)|[^\s()<>"，。、；：！？（）「」『』【】])+(?<![.,;:!?'])/g;
const findUrls = text => [...new Set(text.match(urlPattern))].filter(url => URL.canParse(url));
const shortenUrls = text => text.replace(urlPattern, url => URL.parse(url)?.host ?? url);

const localIcon = url => {
  const favicon = new URL(chrome.runtime.getURL('/_favicon/'));
  favicon.search = new URLSearchParams({ pageUrl: url, size: 32 });
  return favicon.href;
};

const fetchPage = url => new Promise(resolve => {
  const request = new XMLHttpRequest();
  request.open('GET', url);
  request.responseType = 'document';
  request.addEventListener('readystatechange', () => {
    const isHtml = request.getResponseHeader('content-type')?.includes('html');
    if (request.readyState === XMLHttpRequest.HEADERS_RECEIVED && !isHtml) request.abort();
  });
  request.addEventListener('loadend', () => {
    const page = request.status === 200 && request.response;
    if (!page?.title) return resolve();
    resolve({ title: page.title, icon: page.querySelector('link[rel~="icon" i][href]:not([media*="dark"])')?.href });
  });
  request.send();
});

document.addEventListener('DOMContentLoaded', async () => {
  const scroller = document.querySelector('main');
  const list = document.querySelector('.list');
  const empty = document.querySelector('.empty');
  const input = document.querySelector('.composer input');
  const tabs = [...document.querySelectorAll('.tab')];
  const template = document.querySelector('#item');
  const linkTemplate = document.querySelector('#link');

  const activeTab = () => tabs.find(tab => tab.dataset.view === view);
  const above = () => (view === 'todos' ? input : activeTab());
  const firstItem = () => list.querySelector('.item:not([inert])');

  const sibling = (item, direction) => {
    let el = item[direction];
    while (el?.inert) el = el[direction];
    return el;
  };

  const animateHeight = (item, keyframes, timing) => {
    item.classList.add('clip');
    return item.animate(keyframes, { duration: 220, easing: ease, ...timing }).finished.finally(() => item.classList.remove('clip'));
  };

  const flip = (elements, mutate) => {
    const before = elements.map(el => el.getBoundingClientRect().top);
    mutate();
    elements.forEach((el, i) => {
      el.getAnimations().filter(animation => animation.id === 'flip').forEach(animation => animation.cancel());
      const delta = before[i] - el.getBoundingClientRect().top;
      if (delta) el.animate({ transform: [`translateY(${delta}px)`, 'none'] }, { id: 'flip', duration: 220, easing: ease });
    });
  };

  const reorder = (from, to) => {
    visible().splice(to, 0, visible().splice(from, 1)[0]);
    save();
  };

  const drag = (event, item) => {
    if (event.button !== 0 || list.querySelector('.clip')) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const items = [...list.children];
    const rects = items.map(el => el.getBoundingClientRect());
    const from = items.indexOf(item);
    const size = rects[from].height;
    const minShift = rects[0].top - rects[from].top;
    const maxShift = rects.at(-1).bottom - rects[from].bottom;
    const slots = rects.map((rect, i) => (i <= from ? rect.top : rect.bottom - size));
    const bounds = scroller.getBoundingClientRect();
    const startY = event.clientY;
    const startScroll = scroller.scrollTop;
    const stop = new AbortController();
    let pointerY = startY;
    let to = from;
    let frame;

    const follow = () => {
      scroller.scrollTop += (Math.max(0, pointerY - bounds.bottom + 40) - Math.max(0, bounds.top + 40 - pointerY)) / 4;
      const shift = Math.min(maxShift, Math.max(minShift, pointerY - startY + scroller.scrollTop - startScroll));
      const top = rects[from].top + shift;
      to = slots.reduce((best, slot, i) => (Math.abs(slot - top) < Math.abs(slots[best] - top) ? i : best), 0);
      items.forEach((el, i) => {
        const offset = i === from ? shift : i >= to && i < from ? size : i > from && i <= to ? -size : 0;
        el.style.transform = offset ? `translateY(${offset}px)` : '';
      });
      frame = requestAnimationFrame(follow);
    };

    const drop = () => {
      stop.abort();
      cancelAnimationFrame(frame);
      flip(items, () => {
        document.body.classList.remove('sorting');
        item.classList.remove('dragging');
        items.forEach(el => { el.style.transform = ''; });
        if (to !== from) list.insertBefore(item, to > from ? items[to].nextSibling : items[to]);
      });
      if (to !== from) reorder(from, to);
    };

    handle.setPointerCapture(event.pointerId);
    handle.addEventListener('pointermove', move => { pointerY = move.clientY; }, { signal: stop.signal });
    handle.addEventListener('pointerup', drop, { signal: stop.signal });
    handle.addEventListener('pointercancel', drop, { signal: stop.signal });
    document.body.classList.add('sorting');
    item.classList.add('dragging');
    follow();
  };

  const calendar = document.querySelector('.calendar');
  const month = calendar.querySelector('.month');
  const days = calendar.querySelector('.days');
  const clearDate = calendar.querySelector('.clear-date');
  let cursor;
  let selectedDate;
  let onPick;

  const pickDate = isoDate => {
    calendar.hidePopover();
    onPick(isoDate);
  };

  const createDay = date => {
    const day = document.createElement('button');
    const isoDate = toIsoDate(date);
    day.className = 'day';
    day.textContent = date.getDate();
    day.ariaLabel = date.toLocaleDateString('en', { dateStyle: 'full' });
    day.ariaPressed = isoDate === selectedDate;
    day.tabIndex = isoDate === toIsoDate(cursor) ? 0 : -1;
    day.classList.toggle('today', isoDate === toIsoDate(new Date()));
    day.classList.toggle('outside', date.getMonth() !== cursor.getMonth());
    day.addEventListener('click', () => pickDate(isoDate));
    return day;
  };

  const showDate = date => {
    cursor = date;
    const firstOfMonth = new Date(date.getFullYear(), date.getMonth(), 1);
    const firstShown = addDays(firstOfMonth, -firstOfMonth.getDay());
    month.textContent = date.toLocaleDateString('en', { month: 'long', year: 'numeric' });
    days.replaceChildren(...Array.from({ length: 42 }, (_, i) => createDay(addDays(firstShown, i))));
  };

  const goToDate = date => {
    const direction = Math.sign((date.getFullYear() - cursor.getFullYear()) * 12 + date.getMonth() - cursor.getMonth());
    showDate(date);
    if (direction) days.animate({ transform: [`translateX(${direction * 14}px)`, 'none'], opacity: [0, 1] }, { duration: 200, easing: ease });
  };

  const openCalendar = (anchor, isoDate, pick) => {
    selectedDate = isoDate;
    onPick = pick;
    clearDate.disabled = !isoDate;
    showDate(isoDate ? parseDate(isoDate) : new Date());
    calendar.showPopover();
    const { top, bottom } = anchor.getBoundingClientRect();
    const height = calendar.offsetHeight;
    const lowestTop = innerHeight - 8 - height;
    const opensUp = bottom + 6 > lowestTop && top - 6 - height >= 8;
    calendar.classList.toggle('above', opensUp);
    calendar.style.top = `${opensUp ? top - 6 - height : Math.min(bottom + 6, lowestTop)}px`;
    days.querySelector('[tabindex="0"]').focus();
  };

  calendar.querySelector('.previous-month').addEventListener('click', () => goToDate(addMonths(cursor, -1)));
  calendar.querySelector('.next-month').addEventListener('click', () => goToDate(addMonths(cursor, 1)));
  calendar.querySelector('.pick-today').addEventListener('click', () => pickDate(toIsoDate(new Date())));
  clearDate.addEventListener('click', () => pickDate(''));
  calendar.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    calendar.hidePopover();
  });
  days.addEventListener('keydown', event => {
    const target = {
      ArrowLeft: addDays(cursor, -1),
      ArrowRight: addDays(cursor, 1),
      ArrowUp: addDays(cursor, -7),
      ArrowDown: addDays(cursor, 7),
      PageUp: addMonths(cursor, -1),
      PageDown: addMonths(cursor, 1),
    }[event.key];
    if (!target) return;
    event.preventDefault();
    goToDate(target);
    days.querySelector('[tabindex="0"]').focus();
  });
  scroller.addEventListener('scroll', () => calendar.hidePopover());

  const createLink = url => {
    const link = linkTemplate.content.firstElementChild.cloneNode(true);
    const title = link.querySelector('.link-title');
    const icon = link.querySelector('img');
    const { host, origin, pathname } = new URL(url);
    link.href = url;
    link.title = url;
    icon.addEventListener('error', () => { icon.src = localIcon(url); }, { once: true });
    link.querySelector('.link-host').textContent = host;
    const showPage = () => {
      title.textContent = pages[url]?.title ?? `${host}${pathname}`.replace(/\/$/, '');
      icon.src = pages[url]?.icon ?? `${origin}/favicon.ico`;
    };
    if (pages[url]) {
      showPage();
    } else {
      title.textContent = host;
      fetchPage(url).then(page => {
        if (page) {
          pages[url] = page;
          chrome.storage.local.set({ pages });
        }
        showPage();
      });
    }
    return link;
  };

  const createItem = todo => {
    const item = template.content.firstElementChild.cloneNode(true);
    const check = item.querySelector('.check');
    const title = item.querySelector('.title');
    const preview = item.querySelector('.preview');
    const details = item.querySelector('textarea');
    const links = item.querySelector('.links');
    const deadline = item.querySelector('.deadline');
    const schedule = item.querySelector('.schedule');
    let shownUrls = '';
    let original;

    const showDone = done => {
      item.classList.toggle('done', done);
      check.ariaChecked = done;
    };
    const showPreview = () => {
      const line = todo.details.split('\n').find(line => line.replace(urlPattern, '').trim()) ?? '';
      preview.textContent = shortenUrls(line.trim());
    };
    const showDeadline = () => {
      deadline.textContent = todo.deadline ? formatDeadline(todo.deadline) : '';
      deadline.classList.toggle('overdue', isOverdue(todo.deadline));
    };
    const pickDeadline = () => openCalendar(schedule, todo.deadline, isoDate => {
      todo.deadline = isoDate;
      showDeadline();
      save();
    });
    const showLinks = () => {
      const urls = findUrls(`${todo.title}\n${todo.details}`);
      if (urls.join('\n') === shownUrls) return;
      shownUrls = urls.join('\n');
      links.replaceChildren(...urls.map(createLink));
    };
    const openDetails = () => {
      list.querySelector('.open')?.classList.remove('open');
      item.classList.add('open');
      details.focus({ preventScroll: true });
    };
    const toggleDetails = () => {
      if (item.classList.contains('open')) item.classList.remove('open');
      else openDetails();
    };
    const editTitle = () => {
      title.focus();
      getSelection().selectAllChildren(title);
      getSelection().collapseToEnd();
    };
    const takeOut = timing => {
      const next = sibling(item, 'nextElementSibling') ?? sibling(item, 'previousElementSibling');
      if (item.contains(document.activeElement)) (next ?? above()).focus();
      item.inert = true;
      visible().splice(visible().indexOf(todo), 1);
      animateHeight(item, { height: [`${item.offsetHeight}px`, '0px'], opacity: [1, 0] }, timing).then(() => item.remove());
    };
    const remove = () => {
      takeOut();
      save();
    };
    const toggleDone = () => {
      if (view === 'todos') todo.archivedAt = Date.now();
      showDone(view === 'todos');
      (view === 'todos' ? archived : todos).unshift(todo);
      if (!reducedMotion) check.animate({ scale: [1, 1.2, 1] }, { duration: 220, easing: ease });
      takeOut({ delay: 400, duration: 320, easing: 'cubic-bezier(.4, 0, .2, 1)' });
      save();
    };
    const keys = {
      ArrowUp: () => (sibling(item, 'previousElementSibling') ?? above()).focus(),
      ArrowDown: () => sibling(item, 'nextElementSibling')?.focus(),
      Enter: editTitle,
      ArrowRight: openDetails,
      a: toggleDone,
      d: remove,
    };

    title.textContent = shortenUrls(todo.title);
    details.value = todo.details;
    showDone(view === 'archive');
    showPreview();
    showDeadline();
    showLinks();

    item.addEventListener('keydown', event => {
      const action = keys[event.key];
      if (event.target !== item || !action || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      action();
    });

    check.addEventListener('click', toggleDone);

    title.addEventListener('focus', () => {
      original = todo.title;
      if (title.textContent !== todo.title) title.textContent = todo.title;
    });
    title.addEventListener('input', () => {
      todo.title = title.textContent.trim() || original;
      save();
    });
    title.addEventListener('blur', () => {
      title.textContent = shortenUrls(todo.title);
      showLinks();
    });
    title.addEventListener('keydown', event => {
      if (!['Enter', 'Escape'].includes(event.key) || event.isComposing) return;
      event.preventDefault();
      item.focus();
    });

    schedule.addEventListener('click', pickDeadline);

    item.querySelector('.notes').addEventListener('click', toggleDetails);
    preview.addEventListener('click', toggleDetails);
    details.addEventListener('input', () => {
      todo.details = details.value;
      showPreview();
      save();
    });
    details.addEventListener('change', showLinks);
    details.addEventListener('keydown', event => {
      if (!['Enter', 'Escape'].includes(event.key) || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      if (event.key === 'Enter' && event.ctrlKey) {
        document.execCommand('insertText', false, '\n');
        return;
      }
      item.classList.remove('open');
      item.focus();
    });
    item.querySelector('.details').addEventListener('transitionend', event => {
      if (event.propertyName === 'grid-template-rows' && item.classList.contains('open')) {
        item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    });

    item.querySelector('.delete').addEventListener('click', remove);
    item.querySelector('.handle').addEventListener('pointerdown', event => drag(event, item));
    return item;
  };

  const show = name => {
    const direction = name === view ? 0 : name === 'archive' ? 1 : -1;
    view = name;
    document.body.dataset.view = name;
    tabs.forEach(tab => {
      tab.ariaSelected = tab.dataset.view === name;
      tab.tabIndex = tab.dataset.view === name ? 0 : -1;
    });
    list.replaceChildren(...visible().map(createItem));
    scroller.scrollTop = 0;
    if (!direction) return;
    const offset = reducedMotion ? 0 : direction * 10;
    [list, empty].forEach(el => {
      el.animate({ transform: [`translateX(${offset}px)`, 'none'], opacity: [0, 1] }, { duration: 200, easing: ease });
    });
  };

  tabs.forEach(tab => {
    tab.addEventListener('click', () => show(tab.dataset.view));
    tab.addEventListener('keydown', event => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const other = tabs.find(candidate => candidate !== tab);
        show(other.dataset.view);
        other.focus();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        (view === 'todos' ? input : firstItem())?.focus();
      }
    });
  });

  input.addEventListener('keydown', event => {
    const title = input.value.trim();
    if (event.key !== 'Enter' || event.isComposing || !title) return;
    const todo = { title, details: '' };
    todos.unshift(todo);
    save();
    input.value = '';
    const item = createItem(todo);
    list.prepend(item);
    scroller.scrollTo({ top: 0, behavior: 'smooth' });
    animateHeight(item, { height: ['0px', `${item.offsetHeight}px`], opacity: [0, 1] });
  });

  input.addEventListener('keydown', event => {
    const target = !event.isComposing && { ArrowDown: firstItem(), ArrowUp: activeTab() }[event.key];
    if (!target) return;
    event.preventDefault();
    target.focus();
  });

  document.querySelector('.delete-all').addEventListener('click', () => {
    archived = [];
    save();
    const items = [...list.children];
    const exits = items.map((item, i) => {
      item.inert = true;
      const transform = ['none', reducedMotion ? 'none' : 'translateX(-16px)'];
      const delay = Math.min(i, 8) * 20;
      return item.animate({ transform, opacity: [1, 0] }, { duration: 180, delay, easing: ease, fill: 'forwards' }).finished;
    });
    Promise.all(exits).then(() => items.forEach(item => item.remove()));
    activeTab().focus();
  });

  document.querySelector('.theme').addEventListener('click', () => {
    document.startViewTransition(() => {
      root.dataset.theme = localStorage.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    });
  });

  ({ todos = [], archived = [], pages = {} } = await chrome.storage.local.get(['todos', 'archived', 'pages']));
  archived.sort((a, b) => b.archivedAt - a.archivedAt);
  show('todos');
  document.body.classList.add('ready');
});
