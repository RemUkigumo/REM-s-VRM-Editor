// Saved projects and their files, in this browser only (IndexedDB).
let opening;
const db = () => opening ??= new Promise((ok, no) => {
  const r = indexedDB.open('rem-vrm-editor', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('projects', { keyPath: 'id' }); r.result.createObjectStore('files'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
async function run(mode, work) {
  const t = (await db()).transaction(['projects', 'files'], mode), out = work(t.objectStore('projects'), t.objectStore('files'));
  return new Promise((ok, no) => { t.oncomplete = () => ok(out?.result); t.onerror = t.onabort = () => no(t.error); });
}
const range = id => IDBKeyRange.bound(`${id}/`, `${id}/\uffff`);

export const listProjects = async () => (await run('readonly', p => p.getAll())).sort((a, b) => b.changed - a.changed);
export const saveProject = (project, files) => run('readwrite', (p, f) => { p.put(project); for (const [name, value] of files) f.put(value, `${project.id}/${name}`); });
export const removeProject = id => run('readwrite', (p, f) => { p.delete(id); f.delete(range(id)); });
export async function loadFiles(id) {
  const keys = await run('readonly', (p, f) => f.getAllKeys(range(id))), values = await run('readonly', (p, f) => f.getAll(range(id)));
  return new Map(keys.map((k, i) => [k.slice(id.length + 1), values[i]]));
}
