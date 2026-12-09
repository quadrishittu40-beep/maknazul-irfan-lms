import { PrismaClient } from "@prisma/client";
import { spawnSync } from "child_process";

/* Runs on every start. It seeds demo data ONLY when the database has no accounts at all.
   Once the school has any account, nothing here changes anything: no passwords are reset,
   no demo accounts, levels or classes are recreated. */
async function run() {
  const prisma = new PrismaClient();
  const users = await prisma.user.count();
  await prisma.$disconnect();

  if (users > 0) {
    console.log("The database already has accounts. Skipping all seeding.");
    return;
  }

  console.log("Empty database. Running first-time seed...");
  const result = spawnSync("npx", ["tsx", "prisma/seed.ts"], {
    stdio: "inherit",
    shell: true
  });
  if (result.status !== 0) {
    console.error("Seed failed. The server will still start.");
    return;
  }

  spawnSync("npx", ["tsx", "prisma/seed-sample.ts"], {
    stdio: "inherit",
    shell: true
  });
}

run().catch((e) => {
  console.error("Seed check failed (server will still start):", e);
});
