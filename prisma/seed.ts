import 'dotenv/config';
import { prisma } from '../src/lib/prisma';
import bcrypt from 'bcryptjs';

async function main() {
  const initialPassword = process.env.SUPERADMIN_INITIAL_PASSWORD;
  if (!initialPassword || initialPassword.length < 16) {
    throw new Error(
      'Set SUPERADMIN_INITIAL_PASSWORD to a unique password of at least 16 characters before running the seed script.'
    );
  }

  const hashedPassword = await bcrypt.hash(initialPassword, 12);

  const admin = await prisma.user.upsert({
    where: { username: 'admin' },
    update: {},
    create: {
      username: 'admin',
      displayName: 'Super Admin',
      password: hashedPassword,
      isSuperAdmin: true,
    },
  });

  console.log('Seeded superadmin:', admin.username);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
