import { h, icon, modal, field, input, moneyInput, select, segmented, errorText, toast, confirmDialog } from '../dom.js';
import { money, parseMoney, centsToInput, monthLabel, plural } from '../format.js';
import { essentialMonthly, goalProgress, goalSaved, monthOf, addMonths } from '../finance.js';
import { uid, applyEdits } from '../store.js';
import { card, stat, empty, addButton, meter, callout } from './common.js';

export function goalDialog(ctx, existing, preset = {}) {
  const item = existing || { name: '', kind: 'savings', target: null, targetDate: '', monthly: null, ...preset };
  const before = existing ? structuredClone(existing) : null; // to save only what the user changes
  const name = input({ required: true, maxlength: 60, placeholder: 'e.g. Vacation, New laptop', value: item.name });
  const kind = select([['savings', 'Savings goal'], ['emergency', 'Emergency fund']], item.kind);
  const target = moneyInput({ required: true, value: item.target != null ? centsToInput(item.target) : '' });
  const targetDate = input({ type: 'month', placeholder: 'YYYY-MM', value: item.targetDate, min: monthOf(ctx.today) });
  const monthly = moneyInput({ value: item.monthly != null ? centsToInput(item.monthly) : '' });
  const starting = existing ? null : moneyInput({ value: preset.starting ? centsToInput(preset.starting) : '' });
  const hint = h('p', { class: 'field-hint' });
  const updateHint = () => {
    const t = parseMoney(target.value) || 0;
    const start = existing ? goalSaved(existing) : parseMoney(starting?.value) || 0;
    if (t > 0 && /^\d{4}-\d{2}$/.test(targetDate.value)) {
      const months = Math.max(1, Number(targetDate.value.slice(0, 4)) * 12 + Number(targetDate.value.slice(5, 7))
        - (Number(ctx.today.slice(0, 4)) * 12 + Number(ctx.today.slice(5, 7))));
      hint.textContent = `To reach it by ${monthLabel(targetDate.value)}, save about ${money(Math.ceil(Math.max(0, t - start) / months))} a month.`;
    } else hint.textContent = '';
  };
  for (const el of [target, targetDate, starting].filter(Boolean)) el.addEventListener('input', updateHint);
  updateHint();
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('div', { class: 'form-grid' },
      field('Name', name),
      field('Type', kind),
      field('Target amount', target),
      field('Target date (optional)', targetDate),
      field('Plan to save per month', monthly, 'Counted as set aside each month on your dashboard.'),
      starting ? field('Already saved', starting) : null),
    hint,
    error,
    h('div', { class: 'modal-actions' },
      existing ? h('button', {
        type: 'button',
        class: 'btn btn-danger left',
        onclick: async () => {
          dlg.close();
          if (await confirmDialog({ title: `Delete ${existing.name}?`, message: 'This removes the goal and its history. Your actual money is not affected.', confirmLabel: 'Delete goal', danger: true })) {
            ctx.update((d) => { d.goals = d.goals.filter((g) => g.id !== existing.id); });
          }
        },
      }, icon('trash'), 'Delete') : null,
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, existing ? 'Save' : 'Create goal')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = parseMoney(target.value);
    const m = monthly.value.trim() ? parseMoney(monthly.value) : 0;
    const s = starting && starting.value.trim() ? parseMoney(starting.value) : 0;
    if (!name.value.trim()) { error.textContent = 'Give this goal a name.'; return; }
    if (!t || t <= 0) { error.textContent = 'Enter a target amount.'; return; }
    if (targetDate.value && !/^\d{4}-\d{2}$/.test(targetDate.value)) { error.textContent = 'Use the format YYYY-MM for the target date.'; return; }
    if (m === null || m < 0 || s === null || s < 0) { error.textContent = 'Amounts must be positive numbers.'; return; }
    const record = {
      id: existing?.id || uid(),
      name: name.value.trim(),
      kind: kind.value,
      target: t,
      targetDate: targetDate.value,
      monthly: m,
      contributions: existing?.contributions || (s > 0 ? [{ id: uid(), date: ctx.today, amount: s }] : []),
    };
    ctx.update((d) => {
      const i = d.goals.findIndex((g) => g.id === record.id);
      if (i >= 0) d.goals[i] = applyEdits(d.goals[i], before, record); else d.goals.push(record);
    });
    dlg.close();
    toast(existing ? 'Goal saved.' : 'Goal created.');
  });
  const dlg = modal(existing ? `Edit ${existing.name}` : 'New savings goal', form);
}

function contributionDialog(ctx, goal) {
  let direction = 'add';
  const amount = moneyInput({ required: true, value: goal.monthly ? centsToInput(goal.monthly) : '' });
  const date = input({ type: 'date', required: true, value: ctx.today });
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    segmented('direction', [['add', 'Add money'], ['withdraw', 'Take money out']], direction, (v) => { direction = v; }),
    h('div', { class: 'form-grid' }, field('Amount', amount), field('Date', date)),
    error,
    h('div', { class: 'modal-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoney(amount.value);
    if (!cents || cents <= 0) { error.textContent = 'Enter an amount greater than zero.'; return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value)) { error.textContent = 'Choose a date.'; return; }
    ctx.update((d) => {
      const target = d.goals.find((g) => g.id === goal.id);
      if (target) target.contributions.push({ id: uid(), date: date.value, amount: direction === 'add' ? cents : -cents });
    });
    dlg.close();
    const after = ctx.data.goals.find((g) => g.id === goal.id);
    toast(after && goalSaved(after) >= after.target ? `🎉 You reached your ${goal.name} goal!` : 'Saved.');
  });
  const dlg = modal(`${goal.name}`, form);
}

function goalCard(ctx, goal) {
  const p = goalProgress(goal, ctx.today);
  const behind = p.requiredMonthly !== null && goal.monthly < p.requiredMonthly && !p.done;
  return h('section', { class: 'card stack' },
    h('div', { class: 'row between top' },
      h('div', {},
        h('h2', goal.name),
        h('div', { class: 'row', style: { gap: '6px', marginTop: '4px' } },
          h('span', { class: 'badge' }, goal.kind === 'emergency' ? 'Emergency fund' : 'Savings goal'),
          goal.targetDate ? h('span', { class: 'badge' }, `By ${monthLabel(goal.targetDate)}`) : null,
          p.done ? h('span', { class: 'badge badge-good' }, icon('check'), 'Reached') : null)),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: () => contributionDialog(ctx, goal) }, 'Add or withdraw'),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Edit ${goal.name}`, onclick: () => goalDialog(ctx, goal) }, icon('edit')))),
    h('div', { class: 'row between' },
      h('span', {}, h('strong', { style: { fontSize: '1.25rem' } }, money(p.saved)), h('span', { class: 'muted' }, ` of ${money(goal.target)}`)),
      h('span', { class: 'small muted' }, `${Math.round(p.fraction * 100)}%`)),
    meter(p.fraction, { done: p.done }),
    h('p', { class: 'small muted' },
      p.done ? 'Goal reached - nice work.'
        : [
          goal.monthly ? `Planning ${money(goal.monthly)} a month. ` : 'No monthly amount planned yet. ',
          p.requiredMonthly !== null ? `Needs ${money(p.requiredMonthly)} a month to finish on time.` : '',
          !goal.targetDate && goal.monthly > 0 ? `At this rate you'll reach it in ${plural(Math.ceil(p.remaining / goal.monthly), 'month')}.` : '',
        ].join('')),
    behind ? callout('warning', 'Behind schedule', `Raise your monthly amount to ${money(p.requiredMonthly)} or move the target date.`) : null);
}

export function goalsView(ctx) {
  const { data, today } = ctx;
  const essentials = essentialMonthly(data, today);
  const emergency = data.goals.filter((g) => g.kind === 'emergency');
  const emergencySaved = emergency.reduce((sum, g) => sum + goalSaved(g), 0);
  const covered = essentials > 0 ? emergencySaved / essentials : 0;
  const totalSaved = data.goals.reduce((sum, g) => sum + goalSaved(g), 0);
  const monthlyPlan = data.goals.reduce((sum, g) => sum + (goalSaved(g) < g.target ? g.monthly : 0), 0);

  const emergencyCard = card('Emergency fund', 'A cushion for job loss, car repairs or medical bills, so surprises don\'t become new debt.',
    essentials > 0
      ? h('div', { class: 'stack' },
        h('p', {}, 'Your essential costs are about ', h('strong', money(essentials)), ' a month (needs-type bills, typical essential spending and debt minimums).'),
        h('div', { class: 'kpis' },
          stat('Starter fund', money(essentials), 'One month - a first milestone'),
          stat('3 months', money(essentials * 3), 'Common minimum target'),
          stat('6 months', money(essentials * 6), 'For extra security')),
        emergency.length
          ? h('p', { class: 'strong' }, `You have ${money(emergencySaved)} saved - about ${covered.toFixed(1)} months of essentials.`)
          : h('button', {
            type: 'button',
            class: 'btn btn-primary',
            onclick: () => goalDialog(ctx, null, {
              name: 'Emergency fund',
              kind: 'emergency',
              target: essentials * 3,
              targetDate: addMonths(monthOf(today), 12),
            }),
          }, icon('plus'), `Create an emergency fund goal (${money(essentials * 3, { whole: true })})`))
      : h('p', { class: 'muted' }, 'Add your fixed bills and some spending first, and we\'ll size an emergency fund for you.'));

  return h('div', { class: 'stack-lg' },
    h('div', { class: 'kpis' },
      stat('Saved toward goals', money(totalSaved), plural(data.goals.length, 'goal')),
      stat('Planned each month', money(monthlyPlan), 'Set aside before spending')),
    emergencyCard,
    h('div', { class: 'row between' }, h('h2', 'Your goals'), addButton('New goal', () => goalDialog(ctx))),
    data.goals.length
      ? h('div', { class: 'grid-2' }, data.goals.map((g) => goalCard(ctx, g)))
      : card(null, null, empty('Save for a vacation, a car, or a house down payment - track progress here.', 'New goal', () => goalDialog(ctx))));
}
