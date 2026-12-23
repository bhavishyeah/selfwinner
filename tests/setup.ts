// Shared test setup: waitFor/findBy wait up to 5 s instead of 1 s, so slow machines and full parallel runs do not time out.
import { configure } from '@testing-library/react';
configure({ asyncUtilTimeout: 5000 });
