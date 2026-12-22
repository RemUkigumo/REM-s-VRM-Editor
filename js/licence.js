// What the avatar's maker wrote into the file about using and changing it.
const WHO = { OnlyAuthor: 'Only its maker', onlyAuthor: 'Only its maker', ExplicitlyLicensedPerson: 'Only people its maker allowed', onlySeparatelyLicensedPerson: 'Only people its maker allowed', Everyone: 'Everyone', everyone: 'Everyone' };
const OLD = { Redistribution_Prohibited: 'Sharing it is not allowed', CC0: 'CC0, free for everything', CC_BY: 'Credit the maker', CC_BY_NC: 'Credit the maker, no commercial use', CC_BY_SA: 'Credit the maker, share alike',
  CC_BY_NC_SA: 'Credit the maker, no commercial use, share alike', CC_BY_ND: 'Credit the maker, no changed versions', CC_BY_NC_ND: 'Credit the maker, no commercial use, no changed versions', Other: 'Its own licence' };

export function readLicence(json) {
  const v1 = json.extensions?.VRMC_vrm?.meta, v0 = json.extensions?.VRM?.meta, rows = [];
  const add = (name, value, bad) => { if (value) rows.push({ name, value, bad: !!bad }); };
  const link = url => /^https?:\/\//.test(url ?? '') ? url : null;
  if (v1) {
    add('Made by', v1.authors?.join(', '));
    add('May be worn by', WHO[v1.avatarPermission ?? 'onlyAuthor'], v1.avatarPermission !== 'everyone');
    const change = v1.modification ?? 'prohibited';
    add('Changing it', { prohibited: 'Not allowed', allowModification: 'Allowed, but not sharing the changed version', allowModificationRedistribution: 'Allowed' }[change], change === 'prohibited');
    add('Sharing it', v1.allowRedistribution ? 'Allowed' : 'Not allowed', !v1.allowRedistribution);
    if (v1.creditNotation !== 'unnecessary') add('Credit', 'Name the maker');
    return { rows, link: link(v1.otherLicenseUrl) ?? link(v1.licenseUrl) };
  }
  if (!v0) { // world objects; Sketchfab writes these down
    const { extras = {}, copyright } = json.asset ?? {};
    add('Name', extras.title); add('Made by', extras.author?.replace(/\s*\(http.*\)/, '')); add('Licence', extras.license?.replace(/\s*\(http.*\)/, ''), /ND|NC|Standard|Editorial/i.test(extras.license ?? '')); add('Copyright', copyright);
    return { rows, link: link(extras.source) };
  }
  add('Made by', v0.author);
  add('May be worn by', WHO[v0.allowedUserName], v0.allowedUserName !== 'Everyone');
  const strict = /Prohibited|ND/.test(v0.licenseName ?? '');
  add('Licence', OLD[v0.licenseName] ?? v0.licenseName, strict);
  return { rows, link: link(v0.otherLicenseUrl) ?? link(v0.otherPermissionUrl) };
}
