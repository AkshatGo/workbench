const express = require("express");
const users = require("./routes/users");
const User = require("./models/user");
const app = express();
app.set("view engine", "ejs");
app.use(express.static("public"));
app.get("/health", (req, res) => res.send("ok"));
app.get("/", async (req, res) => {
  res.render("home", { count: await User.countDocuments() });
});
app.use("/api/users", users);
app.listen(process.env.PORT || 3000);
