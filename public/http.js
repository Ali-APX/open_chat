export async function api(path, method = 'GET', data) {
  const response = await fetch('/api' + path, {
    method,
    credentials:'same-origin',
    headers: data === undefined ? undefined : {'Content-Type':'application/json'},
    body: data === undefined ? undefined : JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error),{ status:response.status });
  return result;
}

export function node(tag, className = '', content = '') {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = content;
  return element;
}
