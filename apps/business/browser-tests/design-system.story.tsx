import {
  Button,
  EmptyState,
  ErrorState,
  ForbiddenState,
  LoadingState,
  TextField,
} from '@fideleo/ui-web';
import { useState } from 'react';

export function KeyboardAndFormHarness() {
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string>();
  const [value, setValue] = useState('');
  return (
    <main style={{ display: 'grid', gap: 16, maxWidth: 640 }}>
      <Button onClick={() => setCount((current) => current + 1)}>Keyboard action</Button>
      <output aria-label="Action count">{count}</output>
      <TextField
        direction="rtl"
        error={error}
        hint="يبقى النص محفوظاً"
        label="الاسم"
        onChange={(event) => setValue(event.currentTarget.value)}
        value={value}
      />
      <Button variant="secondary" onClick={() => setError('القيمة مطلوبة')}>
        Validate
      </Button>
      <Button disabled>Disabled action</Button>
      <Button loading loadingLabel="Loading action">
        Submit
      </Button>
      <LoadingState title="Loading state" description="Please wait" />
      <EmptyState title="Empty state" description="Nothing here" />
      <ErrorState title="Error state" description="Try again" />
      <ForbiddenState title="Forbidden state" description="Access denied" />
    </main>
  );
}
