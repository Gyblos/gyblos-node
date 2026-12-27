import { BUTTON_VARIANT } from './constants';
import { FormActions } from './Form';
import { Modal } from './Modal';
import {
  PICK_NOTICE_COPY,
  type PickAction,
  type PickNoticeKind,
} from './pick-notice';
import { Button } from './UI';

export function PickNotice({
  kind,
  close,
  run,
}: {
  kind: PickNoticeKind;
  close(): void;
  run(action: PickAction): void;
}) {
  const { title, text, actions } = PICK_NOTICE_COPY[kind];
  return (
    <Modal title={title} size="sm" close={close}>
      <div className="ui-form">
        <p>{text}</p>
        <FormActions>
          {actions.map((action, index) => (
            <Button
              key={action}
              variant={
                index === 0 ? BUTTON_VARIANT.PRIMARY : BUTTON_VARIANT.SECONDARY
              }
              onClick={() => run(action)}
            >
              {action}
            </Button>
          ))}
        </FormActions>
      </div>
    </Modal>
  );
}
