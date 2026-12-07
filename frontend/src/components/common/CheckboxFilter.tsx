import Checkbox from '@mui/material/Checkbox';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormGroup from '@mui/material/FormGroup';
import FormLabel from '@mui/material/FormLabel';

interface CheckboxFilterProps<T extends string | number> {
  label: string;
  options: readonly { value: T; label: string }[];
  value: readonly T[];
  onChange: (next: T[]) => void;
}

export default function CheckboxFilter<T extends string | number>({
  label, options, value, onChange,
}: CheckboxFilterProps<T>) {
  return (
    <FormControl component="fieldset" sx={{ minWidth: 0 }}>
      <FormLabel component="legend">{label}</FormLabel>
      <FormGroup sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
        {options.map((option) => (
          <FormControlLabel
            key={option.value}
            label={option.label}
            sx={{ m: 0 }}
            control={
              <Checkbox
                checked={value.includes(option.value)}
                onChange={(_, checked) => onChange(
                  checked ? [...value, option.value] : value.filter((selected) => selected !== option.value),
                )}
              />
            }
          />
        ))}
      </FormGroup>
    </FormControl>
  );
}
