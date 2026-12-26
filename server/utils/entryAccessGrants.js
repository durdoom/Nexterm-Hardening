const EntryShare = require("../models/EntryShare");
const GroupMember = require("../models/GroupMember");
const Folder = require("../models/Folder");
const { getEntryScope } = require("./resourceValidation");

// E1 — Entry Access Grants (single server-side gate, consumed by validateEntryAccess / listEntries / wsAuth).
// Semantics (owner decision 26.12):
//  - no grant rows  -> legacy scope-based access (owner / organization membership);
//  - grant rows     -> explicit restriction: only listed subjects (plus the scope owner) pass;
//  - visibility != connect: CONNECT_* permissions are still enforced separately;
//  - admin permissions do NOT bypass an explicit restriction.

const subjectIdsForAccount = async (accountId) => {
    const memberships = await GroupMember.findAll({ where: { accountId }, attributes: ["groupId"] });
    return { account: accountId, groups: memberships.map(m => m.groupId) };
};

const getGrantRows = async (entryId) =>
    EntryShare.findAll({ where: { entryId }, raw: true });

const isRestricted = (rows) => rows.length > 0;

const hasGrant = (rows, { account, groups }) => rows.some((row) =>
    row.subjectType === "account" ? row.subjectId === account
        : groups.includes(row.subjectId));

const isEntryRestricted = async (entryId) => isRestricted(await getGrantRows(entryId));

const passesGrantGate = async (accountId, entry) => {
    const rows = await getGrantRows(entry.id);
    if (!isRestricted(rows)) return true;
    const { accountId: ownerAccountId } = await getEntryScope(entry);
    if (ownerAccountId && ownerAccountId === accountId) return true;
    const ids = await subjectIdsForAccount(accountId);
    return hasGrant(rows, ids);
};

const filterGrantedEntries = async (accountId, entries) => {
    if (!entries.length) return entries;
    const rows = await EntryShare.findAll({ where: { entryId: entries.map(e => e.id) }, raw: true });
    const restrictedIds = new Set(rows.map(r => r.entryId));
    if (!restrictedIds.size) return entries;

    // Resolve scope owners in batch (folder-based entries inherit folder.accountId).
    const folderIds = [...new Set(entries.filter(e => e.folderId).map(e => e.folderId))];
    const folders = folderIds.length ? await Folder.findAll({ where: { id: folderIds }, attributes: ["id", "accountId", "organizationId"], raw: true }) : [];
    const folderOwner = new Map(folders.map(f => [f.id, f.accountId]));
    const ids = await subjectIdsForAccount(accountId);

    return entries.filter((entry) => {
        if (!restrictedIds.has(entry.id)) return true;
        const ownerAccountId = entry.folderId ? folderOwner.get(entry.folderId) : entry.accountId;
        if (ownerAccountId && ownerAccountId === accountId) return true;
        return hasGrant(rows.filter(r => r.entryId === entry.id), ids);
    });
};

module.exports = { passesGrantGate, isEntryRestricted, filterGrantedEntries, subjectIdsForAccount };
