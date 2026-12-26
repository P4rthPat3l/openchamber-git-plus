import { RiArrowDownSLine } from '@remixicon/react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useI18n } from './i18n.ts';
import { Button, Checkbox } from './kit.tsx';

/** A value the dialog asks for. A toggle's value is `true` or empty. */
type Field = { id: string; label: string; value: string; options?: string[]; /** All in view, for a choice that matters. */ choices?: { value: string; label: string; note: string }[]; isToggle?: boolean; isOptional?: boolean; isMultiline?: boolean };

export type Question = {
  testId: string;
  title: string;
  body?: string;
  details?: ReactNode;
  fields?: Field[];
  confirmLabel: string;
  isDestructive?: boolean;
  /** A read-only sheet has only its confirm button. */
  hideCancel?: boolean;
  onConfirm: (values: Record<string, string>) => void;
  /** A second way forward. */
  other?: { label: string; isDisabled?: boolean; onPick: () => void };
};

/** The frame has no `confirm()` or form submission, so every question is drawn here. */
export function Dialog(props: Question & { onCancel: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const fields = props.fields ?? [];
  const [values, setValues] = useState(() => Object.fromEntries(fields.map((field) => [field.id, field.value])));
  const isIncomplete = fields.some((field) => !field.isToggle && !field.isOptional && !values[field.id]?.trim());
  const confirm = () => {
    if (!isIncomplete) props.onConfirm(values);
  };
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog className="dialog" data-testid={props.testId} ref={ref} aria-labelledby={`${id}-title`} aria-describedby={props.body ? `${id}-body` : undefined} onClose={props.onCancel}>
      <p className="dialog-title" id={`${id}-title`}>{props.title}</p>
      {props.body ? <p className="dialog-body" id={`${id}-body`}>{props.body}</p> : null}
      {props.details}
      {fields.map((field) => {
        const shared = {
          'data-testid': `${props.testId}-field-${field.id}`,
          value: values[field.id],
          onChange: (event: { target: { value: string } }) => setValues({ ...values, [field.id]: event.target.value }),
        };
        if (field.isToggle) {
          return (
            <div key={field.id} className="dialog-toggle">
              <Checkbox
                testId={shared['data-testid']}
                label={field.label}
                checked={values[field.id] === 'true'}
                onChange={(checked) => setValues({ ...values, [field.id]: checked ? 'true' : '' })}
              />
            </div>
          );
        }
        if (field.choices) {
          return (
            <fieldset key={field.id} className="dialog-field dialog-choices">
              <legend>{field.label}</legend>
              {field.choices.map((choice) => (
                <label key={choice.value} className="dialog-choice">
                  <input
                    type="radio"
                    name={`${id}-${field.id}`}
                    data-testid={`${shared['data-testid']}-${choice.value}`}
                    value={choice.value}
                    checked={values[field.id] === choice.value}
                    onChange={shared.onChange}
                  />
                  <span>
                    {choice.label}
                    <span className="muted dialog-meta">{choice.note}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          );
        }
        return (
          <label key={field.id} className="dialog-field">
            {field.label}
            {field.options ? (
              <span className="dialog-select">
                <select className="oc-sdk oc-sdk-input" {...shared}>
                  {field.options.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
                <RiArrowDownSLine aria-hidden />
              </span>
            ) : field.isMultiline ? (
              <textarea className="oc-sdk oc-sdk-input" rows={8} {...shared} />
            ) : (
              <input className="oc-sdk oc-sdk-input" type="text" placeholder={field.isOptional ? t('common.optional') : undefined} {...shared} onKeyDown={(event) => event.key === 'Enter' && confirm()} />
            )}
          </label>
        );
      })}
      <div className="dialog-actions">
        {props.hideCancel ? null : (
          <Button testId={`${props.testId}-cancel`} label={t('common.cancel')} variant="outline" size="sm" onClick={props.onCancel} />
        )}
        {props.other ? (
          <Button
            testId={`${props.testId}-other`}
            label={props.other.label}
            variant="outline"
            size="sm"
            disabled={props.other.isDisabled}
            onClick={props.other.onPick}
          />
        ) : null}
        <Button
          testId={`${props.testId}-confirm`}
          label={props.confirmLabel}
          variant={props.isDestructive ? 'destructive' : 'default'}
          size="sm"
          disabled={isIncomplete}
          onClick={confirm}
        />
      </div>
    </dialog>
  );
}
