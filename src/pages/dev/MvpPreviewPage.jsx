import { useState } from "react";
import { Card, Field, Select, Textarea } from "../../components/ui/primitives";
import MvpAwards from "../../components/MvpAwards";
import { PAGE_SECTION } from "../SpiritScoresPage";
import MatchMvpEditor from "../tournamentDirector/MatchMvpEditor";
import { EditSection, SpiritScoreTable } from "../tournamentDirector/MatchEditSections";
import { summariseConfirmation, summariseMedia, summariseMvps, summariseSpirit } from "../tournamentDirector/matchEditSummaries";
import { SPIRIT_DIMENSIONS, SPIRIT_MAX_SCORE } from "../../utils/spirit";
import { getMvpCategories } from "../../services/matchMvpService";

/**
 * Dev server only (/dev/mvp-preview): the tournament director's match editor
 * MVP block (MatchMvpEditor) inside the same page and dialog styling as on
 * /admin/tournament-director, in every state, with made-up players and no
 * database. For checking how it looks; nothing is saved.
 */

const ROSTER_A = [
  { id: "a1", name: "Ayanda Mokoena", jersey_number: 7, gender_code: "W" },
  { id: "a2", name: "Bianca van der Merwe", jersey_number: 12, gender_code: "W" },
  { id: "a3", name: "Carel Pretorius", jersey_number: 3, gender_code: "M" },
  { id: "a4", name: "Daniel Nkosi", jersey_number: 21, gender_code: "M" },
  { id: "a5", name: "Esmé Ferreira-Le Roux", jersey_number: null, gender_code: null },
];
const ROSTER_B = [
  { id: "b1", name: "Fatima Adams", jersey_number: 4, gender_code: "W" },
  { id: "b2", name: "Gerhard Botha", jersey_number: 9, gender_code: "M" },
  { id: "b3", name: "Hlengiwe Dlamini", jersey_number: 88, gender_code: "W" },
  { id: "b4", name: "Ivan Smit", jersey_number: 15, gender_code: "M" },
];

const SCENARIOS = [
  {
    key: "gender-empty",
    title: "Male & Female: nothing chosen",
    config: { mode: "per_team_by_gender", spirit: false },
    teams: [
      { teamId: "A", name: "Long Donkeys" },
      { teamId: "B", name: "Ghost" },
    ],
    selection: {},
  },
  {
    key: "gender-filled",
    title: "Male & Female: both chosen for one team, one for the other",
    config: { mode: "per_team_by_gender", spirit: false },
    teams: [
      { teamId: "A", name: "Long Donkeys Ultimate Frisbee Club" },
      { teamId: "B", name: "Ghost" },
    ],
    selection: { A: { male: "a3", female: "a2" }, B: { female: "b1" } },
  },
  {
    key: "single-spirit",
    title: "Single MVP, and Spirit only",
    config: { mode: "per_team", spirit: false },
    teams: [
      { teamId: "A", name: "Long Donkeys" },
      { teamId: "B", name: "Ghost" },
    ],
    selection: { A: { open: "a5" } },
    second: { config: { mode: "none", spirit: true }, selection: { B: { spirit: "b3" } } },
  },
  {
    key: "missing-team",
    title: "Team B not chosen yet, team A roster loading",
    config: { mode: "per_team_by_gender", spirit: false },
    teams: [
      { teamId: "A", name: "Long Donkeys" },
      { teamId: "", name: "Team B" },
    ],
    selection: {},
    loading: true,
  },
];

function Scenario({ scenario, config, initialSelection }) {
  const [selection, setSelection] = useState(initialSelection);
  return (
    <MatchMvpEditor
      categories={getMvpCategories(config)}
      teams={scenario.teams}
      rosters={scenario.loading ? { A: null } : { A: ROSTER_A, B: ROSTER_B }}
      selection={selection}
      onChange={(teamId, next) => setSelection((current) => ({ ...current, [teamId]: next }))}
    />
  );
}

/** The edit dialog's collapsible sections, closed and then open. */
function DialogSectionsSample({ open }) {
  const categories = getMvpCategories({ mode: "per_team_by_gender", spirit: false });
  const teams = [
    { teamId: "A", name: "LDK" },
    { teamId: "B", name: "GHO" },
  ];
  const [spirit, setSpirit] = useState({
    teamA: { rules_knowledge: "2", fouls_contact: "3", self_control: "2", positive_attitude: "3", communication: "2" },
    teamB: {},
  });
  const [selection, setSelection] = useState(open ? { A: { male: "a3", female: "a2" }, B: { female: "b1" } } : { A: { male: "a3", female: "a2" } });
  const total = (scores) => {
    const values = SPIRIT_DIMENSIONS.map(({ key }) => scores?.[key]).filter((v) => v !== "" && v != null);
    return values.length ? values.reduce((sum, v) => sum + Number(v), 0) : null;
  };
  return (
    <Card variant="light" className="relative w-full max-w-3xl p-4" data-scenario={open ? "sections-open" : "sections-closed"}>
      <EditSection
        defaultOpen={open}
        title="Result confirmation"
        summary={summariseConfirmation([
          { name: "LDK", confirmed: true },
          { name: "GHO", confirmed: false },
        ])}
      >
        <p className="text-sm">(tick boxes)</p>
      </EditSection>
      <EditSection
        defaultOpen={open}
        title="Spirit scores"
        summary={summariseSpirit([
          { name: "LDK", total: total(spirit.teamA) },
          { name: "GHO", total: total(spirit.teamB) },
        ])}
      >
        <SpiritScoreTable
          categories={SPIRIT_DIMENSIONS}
          teams={[
            { key: "teamA", name: "LDK" },
            { key: "teamB", name: "Ghost Ultimate Club" },
          ]}
          values={spirit}
          maxScore={SPIRIT_MAX_SCORE}
          onChange={(team, key, value) => setSpirit((c) => ({ ...c, [team]: { ...c[team], [key]: value } }))}
          getTotal={total}
        />
      </EditSection>
      <EditSection defaultOpen={open} title="MVPs" summary={summariseMvps(categories, teams, selection)}>
        <MatchMvpEditor
          categories={categories}
          teams={teams}
          rosters={{ A: ROSTER_A, B: ROSTER_B }}
          selection={selection}
          onChange={(teamId, next) => setSelection((c) => ({ ...c, [teamId]: next }))}
        />
      </EditSection>
      <EditSection defaultOpen={open} title="Media" summary={summariseMedia(open, "youtube")}>
        <p className="text-sm">(media fields)</p>
      </EditSection>
    </Card>
  );
}

/** A Spirit Scores team section's Notes + MVPs row, on the app background. */
function SpiritPageSample() {
  const [value, setValue] = useState({ male: "a3" });
  return (
    <div data-scenario="spirit-page" className="py-3">
      <section className={`${PAGE_SECTION} max-w-xl space-y-3`}>
        <h2 className="text-lg font-semibold">Spirit score for Long Donkeys: –</h2>
        <Field label="Match" className="is-light">
          <Select className="is-light" defaultValue="">
            <option value="">Select a match...</option>
          </Select>
        </Field>
        <div className="flex gap-3">
          <button type="button" className="sc-button is-dark">Submit spirit scores</button>
        </div>
        <div className="grid grid-cols-2 items-start gap-3">
          <Field label="Notes" htmlFor="sample-notes" className="is-light">
            <Textarea className="is-light !min-h-[60px]" id="sample-notes" rows={2} defaultValue="" />
          </Field>
          <MvpAwards
            light
            teamName="Long Donkeys"
            categories={getMvpCategories({ mode: "per_team_by_gender", spirit: false })}
            candidates={ROSTER_A}
            value={value}
            onChange={setValue}
          />
        </div>
      </section>
    </div>
  );
}

export default function MvpPreviewPage() {
  return (
    <>
    <SpiritPageSample />
    <div className="td-page min-h-screen bg-light-page p-4 text-[var(--sc-surface-light-ink)]">
      <h1 className="mb-3 text-xl font-semibold">MVP preview (tournament director match editor)</h1>
      <div className="space-y-6">
        <DialogSectionsSample open={false} />
        <DialogSectionsSample open />
        {SCENARIOS.map((scenario) => (
          <section key={scenario.key} data-scenario={scenario.key}>
            <h2 className="mb-1 text-sm font-semibold">{scenario.title}</h2>
            {/* The edit dialog's own card, without the fixed overlay. */}
            <Card variant="light" className="relative w-full max-w-3xl p-4">
              <Scenario scenario={scenario} config={scenario.config} initialSelection={scenario.selection} />
              {scenario.second ? (
                <Scenario
                  scenario={scenario}
                  config={scenario.second.config}
                  initialSelection={scenario.second.selection}
                />
              ) : null}
            </Card>
          </section>
        ))}
      </div>
    </div>
    </>
  );
}
