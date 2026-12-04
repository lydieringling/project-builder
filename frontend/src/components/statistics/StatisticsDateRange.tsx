import * as React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import DateLocalizationProvider from '@/components/common/DateLocalizationProvider';
import { dayjsToNaturalDate, naturalDateToDayjs } from '@/utils/datetime';
import { statisticsRangeError } from './statisticsModel';

export default function StatisticsDateRange({ from, to, onChange, today }: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
  today?: string;
}) {
  const initial = { from, to };
  const [draft, setDraft] = React.useState(initial);
  const draftRef = React.useRef(draft);
  React.useEffect(() => {
    const next = { from, to };
    draftRef.current = next;
    setDraft(next);
  }, [from, to]);

  const error = statisticsRangeError(draft.from, draft.to, today);
  function change(field: 'from' | 'to', value: string) {
    const next = { ...draftRef.current, [field]: value };
    draftRef.current = next;
    setDraft(next);
    if (!statisticsRangeError(next.from, next.to, today) && (next.from !== from || next.to !== to)) {
      onChange(next.from, next.to);
    }
  }

  return (
    <DateLocalizationProvider>
      <Box sx={{ minWidth: 0 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: 'flex-start' }}>
          {(['from', 'to'] as const).map((field, index) => (
            <DatePicker
              key={field}
              label={today ? (index ? '周期结束' : '周期开始') : (index ? '截止（止）' : '截止（起）')}
              value={naturalDateToDayjs(draft[field])}
              format="YYYY-MM-DD"
              onChange={(value, context) => {
                const date = dayjsToNaturalDate(value);
                change(field, date && !context.validationError ? date : 'incomplete');
              }}
              slotProps={{
                field: { clearable: true, onClear: () => change(field, '') },
                clearButton: { tabIndex: 0 },
                textField: { size: 'small', fullWidth: true, error: Boolean(error) },
              }}
            />
          ))}
        </Stack>
        {error && <Typography role="status" variant="caption" color="error">{error}</Typography>}
      </Box>
    </DateLocalizationProvider>
  );
}
