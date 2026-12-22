// @ts-nocheck — browser code, serialized into the wizard page (see ../index.ts).

/** Row-level security in four steps: the API's role, whose rows, table by table, what a user sees */
export function installRlsGuide(R) {
    const h = R.h;
    const S = R.S;
    const RULES = {
        own: 'Own rows only',
        read: 'Everyone reads, own rows change',
        people: 'People they share an organization with',
        shared: 'Everyone reads, nobody changes',
        open: 'No rule — acl.ts decides',
    };
    const STATES = { applied: ['Active', 'ok', 'lock'], add: ['New', 'brand'], change: ['Changes', 'brand'], remove: ['Goes away', 'warn'], none: ['No rule', 'outline'] };
    const NOTHING = '';

    const guide = () => S.ui.rlsGuide || (S.ui.rlsGuide = {});
    /** The answers on screen: the plan's, with what was changed since */
    function answer(change) {
        const choice = JSON.parse(JSON.stringify(S.rlsPlan.choice));
        change(choice);
        guide().choice = choice;
        return R.loadRlsPlan();
    }

    R.loadRlsPlan = () => {
        const body = guide().choice ? { choice: guide().choice } : {};
        return R.api('POST', '/rls/plan', R.payload(body)).then((plan) => {
            S.rlsPlan = plan.__status >= 400 ? { error: plan.error } : plan;
            if (S.page === 'rls') R.render();
        });
    };

    const row = (name, help, ...control) => h('div', { class: 'field' },
        h('div', null, h('span', { class: 'name', text: name })),
        h('div', null, control, help ? h('div', { class: 'help', text: help }) : null));

    // ── 1. The role ──────────────────────────────────────────────────────
    /** Policies apply to the API: no superuser, no BYPASSRLS, not the owner of the tables */
    R.rlsEnforced = () => {
        const role = S.rls && S.rls.connection;
        return !!role && !role.superuser && !role.bypassrls && !S.rls.tables.some((t) => t.exists && !t.forced && t.owner === role.user);
    };

    async function roleDialog() {
        const form = { name: '', plan: null, error: '', made: null };
        let timer = null;
        const load = async () => {
            const r = await R.api('POST', '/rls/role', R.payload({ name: form.name }));
            form.error = r.__status >= 400 ? r.error : r.exists ? 'The role ' + r.name + ' exists already — choose another name' : '';
            form.plan = r.__status >= 400 ? null : r;
            d.update();
        };
        const d = R.dialog({
            title: 'A database role for the API', wide: true,
            render: () => {
                const plan = form.plan;
                if (form.made) {
                    return {
                        body: [R.notice('warn', form.made.reason, 'The role exists and works. Its password is shown only here.'),
                            Object.keys(form.made.settings).map((key) => h('div', { class: 'form-row' }, h('label', { text: key }),
                                h('div', { class: 'row' }, h('input', { class: 'input mono', readonly: true, value: form.made.settings[key], 'aria-label': key }), R.copyButton(form.made.settings[key]))))],
                        actions: [R.button('Done', { kind: 'primary', onClick: () => d.close() })],
                    };
                }
                return {
                    body: [
                        h('p', { style: { marginTop: 0 } }, 'PostgreSQL applies no policy to a superuser or to the owner of the tables. The API gets a role that may read and write rows, and nothing else; the connection used so far stays for sign-in and for changes to the tables.'),
                        h('div', { class: 'form-row' }, h('label', { for: 'role-name', text: 'Name' }),
                            h('input', { class: 'input mono', id: 'role-name', value: form.name, placeholder: plan ? plan.name : '', oninput: (e) => { form.name = e.target.value.trim(); clearTimeout(timer); timer = setTimeout(load, 300); } })),
                        plan && !plan.allowed ? R.notice('warn', plan.owner + ' may not create roles', 'Have someone who may run this, with a password of your choice. Then set DATABASE_URL to the new role and DATABASE_URL_ADMIN to the connection used now.') : null,
                        form.error ? R.notice('bad', form.error) : null,
                        plan ? h('div', null, h('div', { class: 'console-head' }, R.icon('code'), h('b', { text: 'SQL' }), R.copyButton(plan.statements.join('\n'))), h('pre', { class: 'code', text: plan.statements.join('\n') })) : null,
                        h('div', { class: 'help', text: 'A password is generated. DATABASE_URL and DATABASE_URL_ADMIN are saved to ' + S.state.envFile.display + ' right away.' }),
                    ],
                    actions: [
                        R.button('Cancel', { onClick: () => d.close() }),
                        R.button('Create the role', { kind: 'primary', id: 'role-create', busy: 'Creating…', disabled: !plan || !plan.allowed || !!form.error, onClick: async () => {
                            const r = await R.api('POST', '/rls/role/create', R.payload({ name: form.name }));
                            if (r.__status >= 400 || !r.ok) { form.error = r.error || r.message; d.update(); return; }
                            for (const key of ['DATABASE_URL', 'DATABASE_URL_ADMIN']) { delete S.changes[key]; delete S.revealed[key]; }
                            R.toast('ok', r.message);
                            if (r.settings) { form.made = r; d.update(); } else d.close();
                            await R.reload();
                            await R.loadRls();
                        } }),
                    ],
                };
            },
        });
        await load();
    }

    function roleCard() {
        const role = S.rls.connection;
        const admin = S.rls.admin;
        if (!role) return null;
        const enforced = R.rlsEnforced();
        const why = role.superuser ? 'a superuser' : role.bypassrls ? 'a role with BYPASSRLS' : 'the owner of the tables';
        return R.card({ title: '1 · The API’s database role', icon: 'key', badge: enforced ? R.badge('Policies apply', 'ok', 'check') : R.badge('Policies are skipped', 'warn', 'alert') },
            h('div', { style: { padding: '14px 0' } }, enforced
                ? h('div', null, 'The API connects as ', h('code', { text: role.user }), '. ',
                    admin && !admin.error ? h('span', null, 'Sign-in and changes to the tables use ', h('code', { text: admin.user }), ' (DATABASE_URL_ADMIN).') : null)
                : R.notice('warn', 'The API connects as ' + role.user + ', ' + why, 'PostgreSQL applies no policy to it, so the rules below would do nothing yet.',
                    [R.button('Create a role for the API', { kind: 'primary', size: 'sm', icon: 'plus', id: 'rls-role', onClick: roleDialog })])));
    }

    // ── 2. Whose rows ────────────────────────────────────────────────────
    const conditionOptions = (none, list) => [[NOTHING, none]].concat(...list.map((c) => c.options.map((o) => [c.field + '|' + o.is, c.field + ' ' + o.label])));
    const conditionValue = (c) => (c ? c.field + '|' + c.is : NOTHING);
    const parseCondition = (v) => (v ? { field: v.split('|')[0], is: v.split('|').slice(1).join('|') } : null);

    function ownerCard() {
        const p = S.rlsPlan;
        const owner = p.owners.find((o) => o.model === p.choice.owner);
        const user = p.owners.find((o) => o.kind === 'user').model;
        return R.card({ title: '2 · Whose rows are they?', icon: 'user', description: 'Read from your schema. Correct it if the guess is wrong.' },
            row('Rows belong to', owner.kind === 'tenant' ? 'Everyone in it shares the rows; what each person may do with them stays in src/config/acl.ts.' : 'Each user has rows of their own.',
                // The tables' answers fit the old owner: proposed again
                R.select(p.owners.map((o) => [o.model, o.kind === 'user' ? 'the user (' + o.model + ')' : o.model]), p.choice.owner, (v) => answer((c) => { c.owner = v; c.through = null; c.members = null; c.tables = {}; }), { id: 'rls-owner', label: 'Rows belong to' })),
            owner.kind === 'tenant' ? row('A user belongs to it through', null, owner.through.length > 1
                ? R.select(owner.through.map((t) => [t.id, t.label]), p.choice.through, (v) => answer((c) => { c.through = v; c.members = null; }), { id: 'rls-through', label: 'Through' })
                : h('code', { text: owner.through[0].label })) : null,
            p.memberConditions.length ? row('Members count', 'Invitations nobody accepted, or people who left, should not give access.',
                R.select(conditionOptions('always', p.memberConditions), conditionValue(p.choice.members), (v) => answer((c) => { c.members = parseCondition(v); }), { id: 'rls-members', label: 'Members count when' })) : null,
            p.everythingConditions.length ? row('Every row is visible to', p.choice.everything ? 'Whoever may change ' + user + '.' + p.choice.everything.field + ' can see everything: keep it out of getWritableFields in src/config/acl.ts.' : 'For your own staff, if they work across all of them.',
                R.select(conditionOptions('nobody', p.everythingConditions), conditionValue(p.choice.everything), (v) => answer((c) => { c.everything = parseCondition(v); }), { id: 'rls-everything', label: 'Every row is visible to' })) : null);
    }

    // ── 3. Table by table ────────────────────────────────────────────────
    async function apply(remove) {
        const plan = remove ? await R.api('POST', '/rls/plan', R.payload({ remove: true })) : S.rlsPlan;
        if (plan.__status >= 400) return R.toast('bad', plan.error);
        const names = plan.tables.filter((t) => ['add', 'change', 'remove'].includes(t.state)).map((t) => t.table);
        const ok = await R.confirm({
            title: remove ? 'Remove the rules?' : 'Apply the rules?', danger: !!remove, confirm: remove ? 'Remove them' : 'Apply to the database',
            text: remove ? 'Every request sees all rows again, as far as src/config/acl.ts allows. Policies you wrote yourself stay.'
                : (names.length ? names.join(', ') + '. ' : '') + (plan.via === 'migration' ? 'Written as a migration to prisma/migrations and deployed.' : 'Runs in one transaction.') + ' The answers are saved to config/rls.json.',
            body: h('pre', { class: 'code', style: { marginTop: '12px', maxHeight: '320px', overflow: 'auto' }, text: plan.statements.join('\n\n') }),
        });
        if (!ok) return;
        // Until it is done, nothing else asks the database: a preview in between would show neither state
        guide().applying = true;
        R.render();
        let r;
        try {
            r = await R.api('POST', '/rls/plan/apply', R.payload(remove ? { remove: true, hash: plan.hash } : { choice: plan.choice, hash: plan.hash }));
        } finally {
            guide().applying = false;
        }
        guide().output = r;
        if (r.__status >= 400 || !r.ok) R.toast('bad', r.error || r.message);
        else {
            R.toast('ok', r.message);
            guide().choice = null;
            guide().preview = null;
            // Written by the server, with what was staged here
            if (S.files.rls) delete S.files.rls.text;
            await R.reload();
        }
        await Promise.all([R.loadRls(), R.loadRlsPlan()]);
    }

    function tablesCard() {
        const p = S.rlsPlan;
        const pending = p.tables.filter((t) => ['add', 'change', 'remove'].includes(t.state));
        const active = p.tables.some((t) => ['applied', 'change', 'remove'].includes(t.state));
        const set = (t, rule, via) => answer((c) => { c.tables[t.model] = { rule, via }; });
        const rows = p.tables.map((t) => {
            const [text, kind, icon] = STATES[t.state];
            const path = t.paths.find((x) => x.id === t.via);
            const chooses = t.rule === 'own' || t.rule === 'read';
            return h('tr', null,
                h('td', null, h('b', { text: t.table }), t.notes.map((n) => h('div', { class: 'sub', text: n }))),
                h('td', null, R.select(t.rules.map((r) => [r, RULES[r]]), t.rule, (v) => set(t, v, t.via), { size: 'sm', id: 'rls-rule-' + t.model, label: 'Who sees rows of ' + t.table, disabled: !t.exists || !!guide().applying })),
                h('td', null, !chooses ? h('span', { class: 'faint', text: '—' }) : t.paths.length > 1
                    ? R.select(t.paths.map((x) => [x.id, x.label]), t.via, (v) => set(t, t.rule, v), { size: 'sm', id: 'rls-via-' + t.model, label: 'Owner of ' + t.table })
                    : h('span', { text: path ? path.label : '—' })),
                h('td', { class: 'shrink' }, R.badge(text, kind, icon)));
        });
        const output = guide().output;
        return R.card({
            title: '3 · Table by table', icon: 'database', body: 'flush',
            description: 'The proposal follows the relations of your schema from each row to its owner.',
            footer: [
                guide().applying ? R.button('Applying…', { kind: 'primary', icon: 'play', disabled: true }) : R.button(pending.length || p.statements.length ? 'Apply' + (pending.length ? ' to ' + pending.length + (pending.length === 1 ? ' table' : ' tables') : '') : 'Applied', { kind: 'primary', icon: 'play', id: 'rls-apply', disabled: !p.statements.length || p.unset.length > 0, onClick: () => apply(false) }),
                p.statements.length ? R.button(guide().sql ? 'Hide SQL' : 'Show SQL', { kind: 'ghost', icon: 'code', onClick: () => { guide().sql = !guide().sql; R.render(); } }) : null,
                active ? R.button('Remove the rules', { kind: 'ghost danger', icon: 'trash', disabled: !!guide().applying, onClick: () => apply(true) }) : null,
            ],
        },
        h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
            h('thead', null, h('tr', null, ['Table', 'Who sees its rows', 'Owner', ''].map((x) => h('th', { text: x })))), h('tbody', null, rows))),
        h('div', { style: { padding: '14px 20px 0' } },
            p.unset.length ? R.notice('warn', 'src/config/rls.ts does not set ' + p.unset.join(', '), 'It builds the variables with a function of its own. Add ' + p.unset.map((v) => v + ' (' + p.variables[v] + ')').join(', ') + ' there, then apply.') : null,
            guide().sql && p.statements.length ? h('pre', { class: 'code', text: p.statements.join('\n\n') }) : null,
            output && !output.ok ? R.console('Applying the rules', (output.error || output.message) + (output.output ? '\n\n' + output.output : ''), false) : null,
            active ? R.notice('info', 'What this means for your code', h('ul', null,
                h('li', null, 'Restart the API: it reads the connection and the variables when it starts.'),
                h('li', null, 'Jobs and scripts have no signed-in user, so they see no rows. Use ', h('code', { text: 'authPrisma' }), ' there.'),
                h('li', null, 'A new ' + p.choice.owner + ' row belongs to nobody yet: create it with ', h('code', { text: 'authPrisma' }), ', together with its first member.'))) : null));
    }

    // ── 4. What a user sees ──────────────────────────────────────────────
    function preview(extra) {
        return R.api('POST', '/rls/preview', R.payload(Object.assign({ search: guide().search || undefined }, extra || {}))).then((r) => {
            guide().preview = r.__status >= 400 ? { error: r.error, users: [] } : r;
            if (S.page === 'rls') R.render();
        });
    }
    let timer = null;
    function previewCard() {
        const r = guide().preview;
        const rule = (model) => (S.rlsPlan.tables.find((t) => t.model === model) || {}).state;
        const number = (n) => (n === null || n === undefined ? '?' : n >= r.limit ? r.limit.toLocaleString('en-US') + '+' : n.toLocaleString('en-US'));
        return R.card({ title: '4 · What a user sees', icon: 'eye', description: 'Asked over the API’s own connection, with the variables it would set. Reads only.' },
            h('div', { style: { padding: '14px 0' } },
                !r ? R.button('Look as a user', { icon: 'eye', id: 'rls-preview', busy: 'Counting…', disabled: !!guide().applying, onClick: () => preview() }) : [
                    h('div', { class: 'row', style: { marginBottom: '10px' } },
                        R.search(guide().search, (v) => { guide().search = v; clearTimeout(timer); timer = setTimeout(() => preview(), 350); }, 'Find a user', 'rls-user-search'),
                        r.users.length ? R.select(r.users.map((u) => [u.id, u.label]), r.user ? r.user.id : '', (v) => preview({ id: v }), { id: 'rls-user', label: 'User' }) : h('span', { class: 'muted', text: 'No user found' })),
                    r.error ? R.notice('bad', r.error) : null,
                    r.tables ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
                        h('thead', null, h('tr', null, h('th', { text: 'Table' }), h('th', { class: 'num', text: 'Sees' }), h('th', { class: 'num', text: 'Of' }), h('th'))),
                        h('tbody', null, r.tables.map((t) => h('tr', null,
                            h('td', null, h('b', { text: t.table }), t.error ? h('div', { class: 'sub bad-text', text: t.error }) : null),
                            h('td', { class: 'num', text: number(t.sees) }), h('td', { class: 'num', text: number(t.of) }),
                            h('td', null, rule(t.model) === 'none' ? h('span', { class: 'faint', text: 'no rule' }) : t.of > 0 && t.sees === t.of ? R.badge('every row', 'warn') : t.of > 0 && t.sees === 0 ? R.badge('nothing', 'outline') : null)))))) : null,
                ]));
    }

    R.rlsGuide = () => {
        const p = S.rlsPlan;
        if (!p) return [R.loading('Reading the schema…')];
        if (p.error) return [roleCard(), R.notice('info', 'No proposal', p.error)];
        return [roleCard(), ownerCard(), tablesCard(), previewCard()];
    };
}
