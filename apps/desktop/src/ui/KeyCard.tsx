import { toolNames, type ToolChoice } from './AgentTools';
import { ServiceLogo } from './ServiceLogo';
import { Vortex } from './Vortex';

export function KeyCard({
  name,
  tool,
  limit,
  value,
  created,
}: {
  name: string;
  tool: ToolChoice;
  limit: string;
  value: string;
  created: boolean;
}) {
  return (
    <div className="key-card" data-created={created}>
      <Vortex pulse={created} />
      <div className="key-card-head">
        <span className="preview-tool-logo" key={tool}>
          <ServiceLogo service={toolNames[tool]} />
        </span>
        <span>
          <strong>{name.trim() || 'Untitled key'}</strong>
          <small>{limit}</small>
        </span>
      </div>
      <code>{value}</code>
    </div>
  );
}
