const inlinePattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\|\|[^|\n]+\|\||\*[^*\n]+\*|https?:\/\/[^\s<>"`]+)/g;
const marks = [
  ['**','strong'],['__','u'],['~~','s'],['*','em'],['`','code']
];

function inline(parent,text) {
  let offset = 0;
  for (const match of text.matchAll(inlinePattern)) {
    const value = match[0];
    parent.append(document.createTextNode(text.slice(offset,match.index)));
    const mark = marks.find(([delimiter]) => value.startsWith(delimiter));
    if (mark) {
      const [delimiter,tag] = mark;
      const element = document.createElement(tag);
      element.textContent = value.slice(delimiter.length,-delimiter.length);
      parent.append(element);
    } else if (value.startsWith('||')) {
      const detail = document.createElement('details');
      detail.className = 'spoiler';
      const label = document.createElement('summary');
      label.textContent = 'Spoiler';
      const content = document.createElement('span');
      content.textContent = value.slice(2,-2);
      detail.append(label,content);
      parent.append(detail);
    } else {
      try {
        const url = new URL(value);
        if (!['https:','http:'].includes(url.protocol) || url.username || url.password) throw new Error();
        const link = document.createElement('a');
        link.href = url.href;
        link.rel = 'noopener noreferrer';
        link.target = '_blank';
        link.textContent = value;
        parent.append(link);
      } catch {
        parent.append(document.createTextNode(value));
      }
    }
    offset = match.index+value.length;
  }
  parent.append(document.createTextNode(text.slice(offset)));
}

export function formattedMessage(text) {
  const wrapper = document.createElement('div');
  wrapper.className = 'message-body';
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line === '```') {
      const end = lines.indexOf('```',index+1);
      if (end !== -1) {
        const block = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = lines.slice(index+1,end).join('\n');
        block.append(code);
        wrapper.append(block);
        index = end;
        continue;
      }
    }
    const listMarker = /^([-*]|\d+\.) /.exec(line);
    if (listMarker) {
      const ordered = /^\d/.test(listMarker[1]);
      const pattern = ordered ? /^\d+\. / : /^[-*] /;
      const list = document.createElement(ordered ? 'ol' : 'ul');
      while (index < lines.length && pattern.test(lines[index])) {
        const item = document.createElement('li');
        inline(item,lines[index].replace(pattern,''));
        list.append(item);
        index++;
      }
      wrapper.append(list);
      index--;
      continue;
    }
    const row = document.createElement(line.startsWith('> ') ? 'blockquote' : 'div');
    inline(row,line.startsWith('> ') ? line.slice(2) : line);
    if (!line) row.append(document.createElement('br'));
    wrapper.append(row);
  }
  return wrapper;
}
