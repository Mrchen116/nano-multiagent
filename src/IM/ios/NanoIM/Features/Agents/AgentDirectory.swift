extension Contact {
    func isManaged(by user: AuthUser) -> Bool {
        if let owner_user_id { return owner_user_id == user.id }
        return owner_id == user.id || owner_id == user.owner_id
    }

    func offersWork(to user: AuthUser) -> Bool {
        work_mode == "global" && (role != "personal" || isManaged(by: user))
    }

    /// Search results are already filtered by the server, including signatures and manager names.
    func inAgentDirectory(for user: AuthUser, team: Bool, searching: Bool) -> Bool {
        let mine = isManaged(by: user)
        if role == "personal" { return searching && !mine }
        return searching || mine != team
    }
}
