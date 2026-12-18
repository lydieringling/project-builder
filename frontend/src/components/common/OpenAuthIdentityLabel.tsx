import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { OpenAuthIdentity } from '@/api/openAuth';

export default function OpenAuthIdentityLabel({ identity }: { identity: OpenAuthIdentity }) {
  const { display_name, issuer, subject } = identity;
  return (
    <Stack spacing={0.5} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      <Typography variant="body2" color="text.secondary">OpenAuth 账号</Typography>
      <Typography sx={{ fontWeight: 600 }}>
        {display_name && <bdi>{display_name} · </bdi>}#{subject.slice(-8)}
      </Typography>
      {!display_name && (
        <Typography variant="body2" color="text.secondary">显示名暂不可用，可在 OpenAuth 个人中心核对账号尾号。</Typography>
      )}
      <Typography component="details" variant="caption" color="text.secondary" sx={{ '& summary': { cursor: 'pointer' } }}>
        <summary>查看身份详情</summary>
        {issuer}<br />身份标识 {subject}
      </Typography>
    </Stack>
  );
}
