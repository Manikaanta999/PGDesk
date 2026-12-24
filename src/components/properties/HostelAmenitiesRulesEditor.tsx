import { useState } from 'react';
import { Check, Plus, ShieldCheck, Sparkles, X } from 'lucide-react';

export const PRESET_HOSTEL_AMENITIES: readonly string[] = [
  'High-Speed Wi-Fi',
  '3-Time Meals / Mess',
  'Attached Bathroom',
  'RO Drinking Water',
  'Hot Water / Geyser',
  'Washing Machine',
  'Power Backup',
  'CCTV Security',
  'Two-Wheeler Parking',
  'Study Table & Chair',
  'Housekeeping',
  'Biometric / Warden',
] as const;

export const PRESET_HOUSE_RULES: readonly string[] = [
  'Gate closes at 10:00 PM',
  'No smoking or alcohol inside premises',
  '30-day prior move-out notice required.',
  'Visitors allowed in common area only (till 7:00 PM)',
  'No outside overnight guests without warden permission',
  'Maintain quiet hours after 10:30 PM',
  'Monthly rent due by 5th of every month',
] as const;

interface HostelAmenitiesRulesEditorProps {
  amenities: string[];
  rules: string[];
  onAmenitiesChange: (next: string[]) => void;
  onRulesChange: (next: string[]) => void;
}

function toggleListItem(list: readonly string[], item: string): string[] {
  const key = item.trim().toLowerCase();
  const exists = list.some((entry) => entry.trim().toLowerCase() === key);
  if (exists) {
    return list.filter((entry) => entry.trim().toLowerCase() !== key);
  }
  return [...list, item.trim()];
}

export function HostelAmenitiesRulesEditor({
  amenities,
  rules,
  onAmenitiesChange,
  onRulesChange,
}: HostelAmenitiesRulesEditorProps) {
  const [customAmenity, setCustomAmenity] = useState('');
  const [customRule, setCustomRule] = useState('');

  const addCustomAmenity = () => {
    const trimmed = customAmenity.trim();
    if (!trimmed) return;
    if (!amenities.some((a) => a.trim().toLowerCase() === trimmed.toLowerCase())) {
      onAmenitiesChange([...amenities, trimmed]);
    }
    setCustomAmenity('');
  };

  const addCustomRule = () => {
    const trimmed = customRule.trim();
    if (!trimmed) return;
    if (!rules.some((r) => r.trim().toLowerCase() === trimmed.toLowerCase())) {
      onRulesChange([...rules, trimmed]);
    }
    setCustomRule('');
  };

  const presetAmenityKeys = new Set(PRESET_HOSTEL_AMENITIES.map((a) => a.toLowerCase()));
  const customSelectedAmenities = amenities.filter(
    (a) => !presetAmenityKeys.has(a.trim().toLowerCase())
  );

  const presetRuleKeys = new Set(PRESET_HOUSE_RULES.map((r) => r.toLowerCase()));
  const customSelectedRules = rules.filter((r) => !presetRuleKeys.has(r.trim().toLowerCase()));

  return (
    <div className="sm:col-span-2 space-y-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
      {/* Included Amenities */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
            <Sparkles className="h-3.5 w-3.5 text-[#10B981]" />
            Included Amenities ({amenities.length} selected)
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Shown on public page
          </span>
        </div>

        <div className="mt-2 flex flex-wrap gap-1.5">
          {PRESET_HOSTEL_AMENITIES.map((preset) => {
            const active = amenities.some(
              (a) => a.trim().toLowerCase() === preset.toLowerCase()
            );
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={active}
                onClick={() => onAmenitiesChange(toggleListItem(amenities, preset))}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  active
                    ? 'border-emerald-600 bg-emerald-600 text-white shadow-2xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-500/60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                }`}
              >
                {active && <Check className="h-3 w-3 shrink-0" />}
                <span>{preset}</span>
              </button>
            );
          })}
          {customSelectedAmenities.map((customItem) => (
            <span
              key={customItem}
              className="inline-flex items-center gap-1 rounded-full border border-emerald-600 bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
            >
              <span>{customItem}</span>
              <button
                type="button"
                aria-label={`Remove amenity ${customItem}`}
                onClick={() =>
                  onAmenitiesChange(amenities.filter((a) => a !== customItem))
                }
                className="rounded-full hover:bg-white/20"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>

        <div className="mt-2 flex gap-2">
          <input
            type="text"
            value={customAmenity}
            onChange={(e) => setCustomAmenity(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addCustomAmenity();
              }
            }}
            placeholder="Add custom amenity (e.g., Lift, Gym, AC Dining Hall)"
            className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          />
          <button
            type="button"
            disabled={!customAmenity.trim()}
            onClick={addCustomAmenity}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:border-emerald-500 hover:text-[#065F46] disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <Plus className="h-3 w-3" /> Add
          </button>
        </div>
      </div>

      {/* House Rules */}
      <div className="border-t border-slate-200/80 pt-3 dark:border-slate-800">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
            <ShieldCheck className="h-3.5 w-3.5 text-[#10B981]" />
            House Rules ({rules.length} active)
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Tap to toggle or add custom
          </span>
        </div>

        <div className="mt-2 flex flex-wrap gap-1.5">
          {PRESET_HOUSE_RULES.map((preset) => {
            const active = rules.some((r) => r.trim().toLowerCase() === preset.toLowerCase());
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={active}
                onClick={() => onRulesChange(toggleListItem(rules, preset))}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-left text-[11px] font-semibold transition-colors ${
                  active
                    ? 'border-cyan-600 bg-cyan-600 text-white shadow-2xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-cyan-500/60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                }`}
              >
                {active && <Check className="h-3 w-3 shrink-0" />}
                <span>{preset}</span>
              </button>
            );
          })}
        </div>

        {customSelectedRules.length > 0 && (
          <ul className="mt-2 space-y-1.5">
            {customSelectedRules.map((rule) => (
              <li
                key={rule}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <span>{rule}</span>
                <button
                  type="button"
                  aria-label={`Remove rule ${rule}`}
                  onClick={() => onRulesChange(rules.filter((r) => r !== rule))}
                  className="text-rose-500 hover:text-rose-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-2 flex gap-2">
          <input
            type="text"
            value={customRule}
            onChange={(e) => setCustomRule(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addCustomRule();
              }
            }}
            placeholder="Add custom house rule (e.g., ID proof mandatory at check-in)"
            className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          />
          <button
            type="button"
            disabled={!customRule.trim()}
            onClick={addCustomRule}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:border-emerald-500 hover:text-[#065F46] disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <Plus className="h-3 w-3" /> Add Rule
          </button>
        </div>
      </div>
    </div>
  );
}
