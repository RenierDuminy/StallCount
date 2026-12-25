import { getTemplateById } from "../../data/bracketTemplates";
import { columnHeading } from "../playoff/bracketFormat";

// One side of a sketched game, in words: a pool position when the sketch has
// one, else where the template says the team comes from (a winner or loser).
function describeSide(node, sourceKey, templateNode, nodeNames) {
  const source = node[sourceKey] || {};
  if (source.poolName || source.divisionName) {
    const pool =
      source.divisionName && source.poolName && source.divisionName !== source.poolName
        ? `${source.divisionName} ${source.poolName}`
        : source.poolName || source.divisionName;
    return source.rank ? `${pool} #${source.rank}` : pool;
  }
  const templateSource = templateNode?.[sourceKey];
  if (templateSource?.kind === "winner") return `Winner ${nodeNames.get(templateSource.node) || "of earlier game"}`;
  if (templateSource?.kind === "loser") return `Loser ${nodeNames.get(templateSource.node) || "of earlier game"}`;
  if (templateSource?.kind === "bye") return "Bye";
  return "TBC";
}

/**
 * A wizard bracket sketch drawn as columns of games by round, for the
 * Playoffs step. Read-only; the editor above it is where it changes.
 */
export default function BracketSketchPreview({ bracket }) {
  const nodes = bracket?.nodes || [];
  if (!nodes.length) return null;
  const template = bracket.templateId ? getTemplateById(bracket.templateId) : null;
  const templateNodes = new Map((template?.nodes || []).map((node) => [node.key, node]));
  const nodeNames = new Map((template?.nodes || []).map((node) => [node.key, node.name || node.key]));
  nodes.forEach((node) => {
    if (node.templateKey && node.name) nodeNames.set(node.templateKey, node.name);
  });
  const roundOf = (node) => Number(node.round) || 0;
  const rounds = [...new Set(nodes.map(roundOf))].sort((a, b) => a - b);

  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold text-ink">Preview</p>
      <div className="flex gap-3 overflow-x-auto pb-1">
        {rounds.map((round, index) => {
          const roundNodes = nodes
            .filter((node) => roundOf(node) === round)
            .sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
          return (
            <div key={round} className="min-w-[11rem] flex-1 space-y-2">
              <p className="text-xs font-semibold text-ink-muted">
                {round ? columnHeading({ round, nodes: roundNodes }, rounds.length, index, bracket.type) : "No round"}
              </p>
              {roundNodes.map((node) => {
                const templateNode = node.templateKey ? templateNodes.get(node.templateKey) : null;
                return (
                  <div key={node.id} className="space-y-0.5 rounded-lg border border-border px-2 py-1.5 text-xs">
                    <p className="font-semibold text-ink">{node.name || "Untitled game"}</p>
                    <p className="text-ink">{describeSide(node, "sourceA", templateNode, nodeNames)}</p>
                    <p className="text-ink">{describeSide(node, "sourceB", templateNode, nodeNames)}</p>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
